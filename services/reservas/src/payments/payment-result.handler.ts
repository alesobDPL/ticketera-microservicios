import { MESSAGE_TYPES, type F3Message } from '@ticketera/contracts';
import {
  buildEnvelope,
  writeOutbox,
  type DemoTelemetry,
  type TraceInput,
} from '@ticketera/messaging';
import { sql, type Transaction } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../db/database';
import { ReservationsRepository } from '../reservations/reservations.repository';
import { AvailabilityCache } from '../seats/availability.cache';
import { releaseSeats, SeatsRepository } from '../seats/seats.repository';
import { decideResult } from './result-rules';

export class PaymentResultHandler {
  constructor(
    private readonly reservations: ReservationsRepository,
    private readonly seats: SeatsRepository,
    private readonly availability: AvailabilityCache,
    private readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>,
    private readonly telemetry: DemoTelemetry,
  ) {}

  async handle(
    trx: Transaction<Database>,
    message: F3Message,
  ): Promise<() => Promise<void>> {
    const { type, messageId, correlationId, payload } = message;
    const reservationId = payload.reservationId;
    const context = { correlationId, reservationId, messageId, type };
    const noop = async () => {
      this.logger.info(context, 'Resultado ignorado');
    };
    if (
      type !== MESSAGE_TYPES.PAYMENT_APPROVED &&
      type !== MESSAGE_TYPES.PAYMENT_REJECTED &&
      type !== MESSAGE_TYPES.PAYMENT_REFUNDED
    )
      return noop;

    const reservation = await trx
      .selectFrom('reservations')
      .selectAll()
      .where('id', '=', reservationId)
      .forUpdate()
      .executeTakeFirst();
    if (!reservation) return noop;

    const decision = decideResult(
      { status: reservation.status, refundStatus: reservation.refund_status },
      type,
    );
    if (decision === 'noop') return noop;

    const eventId = reservation.event_id;
    const envelopeContext = { correlationId, causationId: messageId };
    // Solo se llama desde los efectos posteriores al commit.
    const trace = (status: TraceInput['status'], detail: string) =>
      this.telemetry.trace({
        correlationId: reservation.correlation_id,
        userId: reservation.user_id,
        step: 'reservas',
        status,
        detail,
        reservationId,
      });

    if (decision === 'refund') {
      await trx
        .updateTable('reservations')
        .set({ refund_status: 'requested' })
        .where('id', '=', reservationId)
        .execute();
      await writeOutbox(
        trx,
        buildEnvelope({
          ...envelopeContext,
          type: MESSAGE_TYPES.PAYMENTS_REFUND,
          payload: { reservationId },
        }),
      );
      return async () => {
        this.logger.warn(context, 'Pago tardío; se pide el reembolso');
        trace('retry', 'Pago tardío: se pide el reembolso');
      };
    }

    if (decision === 'refund_done') {
      await trx
        .updateTable('reservations')
        .set({ refund_status: 'done' })
        .where('id', '=', reservationId)
        .execute();
      return async () => {
        this.logger.info(context, 'Resultado aplicado');
        trace('failed', 'Venció; el cobro fue reembolsado');
      };
    }

    let applied: Pick<TraceInput, 'status' | 'detail'> | undefined;

    if (decision === 'confirm') {
      await this.seats.sellSeats(trx, reservationId, eventId);
      const { confirmed_at } = await trx
        .updateTable('reservations')
        .set({
          status: 'CONFIRMED',
          status_reason: 'confirmed',
          confirmed_at: sql<Date>`now()`,
        })
        .where('id', '=', reservationId)
        .returning('confirmed_at')
        .executeTakeFirstOrThrow();
      const confirmed = buildEnvelope({
        ...envelopeContext,
        type: MESSAGE_TYPES.RESERVATION_CONFIRMED,
        payload: {
          reservationId,
          buyer: {
            name: reservation.buyer_name,
            email: reservation.buyer_email,
          },
          event: {
            id: eventId,
            name: reservation.event_name,
            startsAt: reservation.event_starts_at.toISOString(),
          },
          seats: await this.reservations.findSeats(reservationId, trx),
          totalClp: reservation.total_clp,
          confirmedAt: confirmed_at!.toISOString(),
          userId: reservation.user_id,
        },
      });
      await writeOutbox(trx, confirmed);
      applied = { status: 'ok', detail: 'Pago aprobado: asientos vendidos' };
    } else if (message.type === MESSAGE_TYPES.PAYMENT_REJECTED) {
      await releaseSeats(trx, reservationId, eventId);
      await trx
        .updateTable('reservations')
        .set({
          status: 'CANCELLED',
          status_reason: 'payment_rejected',
          payment_rejection_reason: message.payload.reason,
        })
        .where('id', '=', reservationId)
        .execute();
      await writeOutbox(
        trx,
        buildEnvelope({
          ...envelopeContext,
          type: MESSAGE_TYPES.RESERVATION_CANCELLED,
          payload: { reservationId, eventId, reason: 'payment_rejected' },
        }),
      );
      applied = {
        status: 'failed',
        detail: `Compensación: pago rechazado (${message.payload.reason}), asientos liberados`,
      };
    }

    return async () => {
      this.logger.info(context, 'Resultado aplicado');
      if (applied) trace(applied.status, applied.detail);
      await this.availability.invalidate([eventId]);
    };
  }
}
