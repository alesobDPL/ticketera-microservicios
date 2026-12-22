import { Injectable } from '@nestjs/common';
import type { F3Message } from '@ticketera/contracts';
import type { Transaction } from 'kysely';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { Database } from '../db/database';

export type DemoExpiredEnvelope = Extract<F3Message, { type: 'reservation.demo_expired' }>;

/**
 * Error de aplicación (no es un tipo de @ticketera/contracts): lanzarlo dentro
 * de `handle` hace que `createIdempotentConsumer` reintregue el mensaje según
 * su propia lógica de `x-delivery-count`, hasta agotar `x-delivery-limit` y
 * caer a la DLQ.
 */
export class TicketsNotIssuedYetError extends Error {
  constructor(reservationId: string) {
    super(`La reserva ${reservationId} aún no tiene entradas emitidas`);
    this.name = 'TicketsNotIssuedYetError';
  }
}

/**
 * Procesa `reservation.demo_expired`: marca como vencidas las entradas ya
 * emitidas de la reserva. Si la reserva todavía no tiene entradas (el mensaje
 * de `reservation.confirmed` no se ha procesado aún), lanza
 * `TicketsNotIssuedYetError` para que se reintente más tarde.
 */
@Injectable()
export class DemoExpiredHandler {
  constructor(
    @InjectPinoLogger(DemoExpiredHandler.name) private readonly logger: PinoLogger,
  ) {}

  async handle(trx: Transaction<Database>, envelope: DemoExpiredEnvelope): Promise<void> {
    const { reservationId } = envelope.payload;

    const updated = await trx
      .updateTable('tickets')
      .set({ demo_expired: true, demo_expired_at: new Date() })
      .where('reservation_id', '=', reservationId)
      .where('demo_expired', '=', false)
      .executeTakeFirst();

    if (updated.numUpdatedRows === 0n) {
      const existing = await trx
        .selectFrom('tickets')
        .select((eb) => eb.fn.countAll().as('count'))
        .where('reservation_id', '=', reservationId)
        .executeTakeFirstOrThrow();
      if (Number(existing.count) === 0) {
        throw new TicketsNotIssuedYetError(reservationId);
      }
    }

    this.logger.info(
      {
        reservationId,
        messageId: envelope.messageId,
        type: envelope.type,
        correlationId: envelope.correlationId,
      },
      'Entradas marcadas como vencidas',
    );
  }
}
