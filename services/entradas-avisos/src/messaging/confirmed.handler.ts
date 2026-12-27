import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { F3Message } from '@ticketera/contracts';
import type { Transaction } from 'kysely';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { ENTRADAS_CONFIG, type EntradasConfig } from '../config';
import type { Database } from '../db/database';
import { buildTicketEmail } from '../notifications/email-template';
import { readableCode, signTicket } from '../tickets/ticket-code';

export type ConfirmedEnvelope = Extract<F3Message, { type: 'reservation.confirmed' }>;

/**
 * Procesa `reservation.confirmed`: emite una entrada firmada por asiento y una
 * única notificación pendiente para la reserva. Ambos insert corren dentro de
 * la `trx` que entrega `createIdempotentConsumer`; las claves únicas
 * (reservation_id, seat_id) y (reservation_id) hacen que reintentos y
 * reentregas no dupliquen filas.
 */
@Injectable()
export class ConfirmedHandler {
  constructor(
    @Inject(ENTRADAS_CONFIG) private readonly config: EntradasConfig,
    @InjectPinoLogger(ConfirmedHandler.name) private readonly logger: PinoLogger,
  ) {}

  async handle(trx: Transaction<Database>, envelope: ConfirmedEnvelope): Promise<void> {
    const { reservationId, buyer, event, seats } = envelope.payload;

    const issued: Array<{ seatLabel: string; code: string; cid: string }> = [];
    for (const seat of seats) {
      const ticketId = randomUUID();
      const { signature } = signTicket(this.config.TICKET_HMAC_SECRET, ticketId);
      const code = readableCode(ticketId);

      await trx
        .insertInto('tickets')
        .values({
          id: ticketId,
          reservation_id: reservationId,
          seat_id: seat.seatId,
          seat_label: seat.label,
          owner_email: buyer.email,
          event_id: event.id,
          event_name: event.name,
          event_starts_at: new Date(event.startsAt),
          code,
          signature,
        })
        .onConflict((oc) => oc.columns(['reservation_id', 'seat_id']).doNothing())
        .execute();

      issued.push({ seatLabel: seat.label, code, cid: ticketId });
    }

    const email = buildTicketEmail({
      buyerName: buyer.name,
      event: { name: event.name, startsAt: event.startsAt },
      tickets: issued,
      reservationId,
    });

    await trx
      .insertInto('notifications')
      .values({
        id: randomUUID(),
        reservation_id: reservationId,
        recipient: buyer.email,
        subject: email.subject,
        body_text: email.text,
        body_html: email.html,
        user_id: envelope.payload.userId ?? null,
        correlation_id: envelope.correlationId,
      })
      .onConflict((oc) => oc.column('reservation_id').doNothing())
      .execute();

    this.logger.info(
      {
        reservationId,
        messageId: envelope.messageId,
        type: envelope.type,
        correlationId: envelope.correlationId,
        ticketCount: issued.length,
      },
      'Entradas emitidas',
    );
  }
}
