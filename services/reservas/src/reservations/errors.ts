import { HttpException } from '@nestjs/common';
import { ERROR_CODES, type ReservationStatus } from '@ticketera/contracts';

type ReservationFailure =
  | {
      code:
        | 'invalid_request'
        | 'invalid_seats'
        | 'idempotency_key_required'
        | 'unauthorized'
        | 'reservation_not_found'
        | 'ip_seat_limit'
        | 'reservations_unavailable';
    }
  | { code: 'seats_unavailable'; seats: string[] }
  | { code: 'active_hold_exists'; reservationId: string }
  | { code: 'reservation_not_held'; status: ReservationStatus }
  | { code: 'reservation_not_expirable'; status: ReservationStatus }
  | {
      code: 'reservation_expired' | 'payment_already_started';
      reservationId: string;
      status: ReservationStatus;
    };

export class ReservationError extends Error {
  constructor(readonly failure: ReservationFailure) {
    super(ERROR_CODES[failure.code].message);
    this.name = ReservationError.name;
  }

  toHttpException(): HttpException {
    const { status, message } = ERROR_CODES[this.failure.code];
    return new HttpException({ error: { ...this.failure, message } }, status);
  }
}

// lock_timeout (55P03) e interbloqueo (40P01): otra transacción tiene la fila.
function isLockFailure(error: Error & { code: unknown }): boolean {
  return error.code === '40P01' || error.code === '55P03';
}

export function handleExpireFailure(error: unknown): never {
  if (error instanceof Error && 'code' in error && isLockFailure(error)) {
    throw new ReservationError({ code: 'reservations_unavailable' });
  }
  throw error;
}

// Esperar el turno de la IP no dice nada de los asientos.
export const handleClientLockFailure: (error: unknown) => never =
  handleExpireFailure;

export async function handleHoldFailure(
  error: unknown,
  seatIds: string[],
  findBlockingId: () => Promise<string | undefined>,
): Promise<void> {
  if (error instanceof Error && 'code' in error) {
    if (isLockFailure(error)) {
      throw new ReservationError({ code: 'seats_unavailable', seats: seatIds });
    }
    if (
      error.code === '23505' &&
      'constraint' in error &&
      error.constraint === 'reservations_one_active_hold'
    ) {
      const reservationId = await findBlockingId();
      if (reservationId !== undefined) {
        throw new ReservationError({
          code: 'active_hold_exists',
          reservationId,
        });
      }
      // La reserva conflictiva se soltó entre el rollback y la consulta.
      return;
    }
  }
  throw error;
}
