import { MESSAGE_TYPES, type ReservationStatus } from '@ticketera/contracts';
import {
  buildEnvelope,
  writeOutbox,
  type TraceInput,
} from '@ticketera/messaging';
import { sql, type Transaction } from 'kysely';
import type { Database } from '../db/database';
import { releaseSeats } from '../seats/seats.repository';

export type ExpireOutcome =
  | {
      kind: 'expired';
      eventId: string;
      envelope: ReturnType<typeof buildEnvelope>;
      // Quien llama la emite después del commit.
      trace: TraceInput;
    }
  | { kind: 'already_expired' }
  | { kind: 'not_found' }
  | { kind: 'not_expirable'; status: ReservationStatus }
  | { kind: 'skipped' };

export interface ExpireReservationOptions {
  id: string;
  userId?: string;
  ignoreDeadline: boolean;
}

/**
 * Única implementación de la transición HELD/PAYMENT_PENDING -> EXPIRED.
 * El barrido periódico la usa con `ignoreDeadline: false` y conserva
 * `SKIP LOCKED` (omite filas bloqueadas por otra vuelta/transacción). El
 * botón "vencer reserva ya" usa `ignoreDeadline: true` sin `SKIP LOCKED`:
 * espera el bloqueo de fila, apoyándose en el `lock_timeout=1000` ya
 * configurado en el pool de `ReservasDatabase` para obtener una respuesta
 * definitiva en vez de omitir la reserva en silencio.
 */
export async function expireReservation(
  trx: Transaction<Database>,
  { id, userId, ignoreDeadline }: ExpireReservationOptions,
): Promise<ExpireOutcome> {
  let query = trx
    .selectFrom('reservations')
    .select([
      'event_id',
      'status',
      'correlation_id',
      'user_id',
      sql<boolean>`expires_at <= now()`.as('expired'),
    ])
    .where('id', '=', id);
  if (userId !== undefined) {
    query = query.where('user_id', '=', userId);
  }

  const reservation = ignoreDeadline
    ? await query.forUpdate().executeTakeFirst()
    : await query.forUpdate().skipLocked().executeTakeFirst();

  if (!reservation) {
    // Con `userId`: no existe o es de otro usuario (404 en la capa de servicio).
    // Sin `userId` (barrido): la fila ya no está en el lote, o está bloqueada
    // por otra transacción y `SKIP LOCKED` la omitió.
    return userId !== undefined ? { kind: 'not_found' } : { kind: 'skipped' };
  }
  if (reservation.status === 'EXPIRED') {
    return { kind: 'already_expired' };
  }
  if (reservation.status !== 'HELD' && reservation.status !== 'PAYMENT_PENDING') {
    return { kind: 'not_expirable', status: reservation.status };
  }
  if (!ignoreDeadline && !reservation.expired) {
    return { kind: 'skipped' };
  }

  const eventId = reservation.event_id;
  const seatsQuery = trx
    .selectFrom('event_seats')
    .where('event_id', '=', eventId)
    .where('reservation_id', '=', id);
  const { count } = await seatsQuery
    .select(sql<number>`count(*)::int`.as('count'))
    .executeTakeFirstOrThrow();
  const lockedSeats = await (ignoreDeadline
    ? seatsQuery.select('seat_id').orderBy('seat_id').forUpdate()
    : seatsQuery.select('seat_id').orderBy('seat_id').forUpdate().skipLocked()
  ).execute();
  if (lockedSeats.length !== count) {
    return { kind: 'skipped' };
  }

  // releaseSeats reutiliza los bloqueos de asiento que ya tiene esta transacción.
  await releaseSeats(trx, id, eventId);
  const reason =
    reservation.status === 'HELD' ? 'hold_expired' : 'payment_expired';
  await trx
    .updateTable('reservations')
    .set({ status: 'EXPIRED', status_reason: reason, expires_at: sql<Date>`now()` })
    .where('id', '=', id)
    .execute();
  const envelope = buildEnvelope({
    type: MESSAGE_TYPES.RESERVATION_EXPIRED,
    correlationId: reservation.correlation_id,
    payload: { reservationId: id, eventId, reason },
  });
  await writeOutbox(trx, envelope);
  const trace: TraceInput = {
    correlationId: reservation.correlation_id,
    userId: reservation.user_id,
    step: 'reservas',
    status: 'failed',
    detail:
      reason === 'hold_expired'
        ? 'Venció la retención: asientos liberados'
        : 'Venció el plazo de pago: asientos liberados',
    reservationId: id,
  };
  return { kind: 'expired', eventId, envelope, trace };
}
