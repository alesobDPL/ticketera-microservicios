import { Injectable, Logger } from '@nestjs/common';
import type {
  InternalCreateHoldRequest,
  Reservation,
  ReservationResponse,
} from '@ticketera/contracts';
import { ReservasDatabase } from '../db/database';
import { AvailabilityCache } from '../seats/availability.cache';
import { releaseSeats, SeatsRepository } from '../seats/seats.repository';
import { handleHoldFailure, ReservationError } from './errors';
import { ReservationsRepository } from './reservations.repository';

export function computeTotal(priceClp: number, seatCount: number): number {
  if (!Number.isInteger(seatCount) || seatCount < 1) {
    throw new RangeError(
      'La cantidad de asientos debe ser un entero positivo.',
    );
  }
  return priceClp * seatCount;
}

type TransitionFields =
  'statusReason' | 'paymentRejectionReason' | 'confirmedAt';

type StoredReservation = Omit<
  Reservation,
  'expiresAt' | 'seats' | TransitionFields
> &
  Partial<Pick<Reservation, TransitionFields>> & {
    expiresAt: Date;
  };

function reservationResponse(
  reservation: StoredReservation,
  seats: Reservation['seats'],
): ReservationResponse {
  return {
    reservation: {
      ...reservation,
      expiresAt: reservation.expiresAt.toISOString(),
      seats,
      statusReason: reservation.statusReason ?? null,
      paymentRejectionReason: reservation.paymentRejectionReason ?? null,
      confirmedAt: reservation.confirmedAt ?? null,
    },
  };
}

@Injectable()
export class ReservationsService {
  private readonly logger = new Logger(ReservationsService.name);

  constructor(
    private readonly db: ReservasDatabase,
    private readonly reservations: ReservationsRepository,
    private readonly seats: SeatsRepository,
    private readonly availability: AvailabilityCache,
  ) {}

  async hold(
    userId: string,
    request: InternalCreateHoldRequest,
    correlationId: string,
  ): Promise<ReservationResponse> {
    const { eventId, seatIds, event } = request;
    for (;;) {
      let response: ReservationResponse;
      try {
        response = await this.db
          .transaction()
          .setIsolationLevel('read committed')
          .execute(async (trx) => {
            const locked = await this.seats.lockSeats(trx, eventId, seatIds);
            if (locked.length !== seatIds.length) {
              throw new ReservationError({ code: 'invalid_seats' });
            }
            const unavailable = locked
              .filter(({ status }) => status !== 'available')
              .map(({ seatId }) => seatId);
            if (unavailable.length) {
              throw new ReservationError({
                code: 'seats_unavailable',
                seats: unavailable,
              });
            }
            const seats = locked.map(({ seatId, label }) => ({
              seatId,
              label,
            }));
            const reservation = await this.reservations.createHold(
              trx,
              userId,
              request,
              correlationId,
              computeTotal(event.priceClp, seats.length),
            );
            await this.seats.holdSeats(trx, reservation.id, eventId, seats);
            return reservationResponse(reservation, seats);
          });
      } catch (error) {
        await handleHoldFailure(error, seatIds, () =>
          this.reservations.findBlockingId(userId, eventId),
        );
        continue;
      }
      await this.availability.invalidate([eventId]);
      return response;
    }
  }

  async getActive(
    userId: string,
    eventId: string,
  ): Promise<ReservationResponse> {
    return this.withSeats(await this.reservations.findActive(userId, eventId));
  }

  async getById(userId: string, id: string): Promise<ReservationResponse> {
    return this.withSeats(await this.reservations.findById(userId, id));
  }

  async release(userId: string, id: string): Promise<void> {
    const eventId = await this.db
      .transaction()
      .setIsolationLevel('read committed')
      .execute(async (trx) => {
        const reservation = await this.reservations.lockById(trx, userId, id);
        if (!reservation) {
          throw new ReservationError({ code: 'reservation_not_found' });
        }
        if (reservation.status !== 'HELD') {
          this.logger.warn({
            reservationId: id,
            status: reservation.status,
            msg: 'La reserva ya no está retenida',
          });
          throw new ReservationError({
            code: 'reservation_not_held',
            status: reservation.status,
          });
        }
        await releaseSeats(trx, reservation.id, reservation.eventId);
        await this.reservations.cancel(trx, reservation.id);
        return reservation.eventId;
      });
    await this.availability.invalidate([eventId]);
  }

  private async withSeats(
    reservation: StoredReservation | undefined,
  ): Promise<ReservationResponse> {
    if (!reservation) {
      throw new ReservationError({ code: 'reservation_not_found' });
    }
    return reservationResponse(
      reservation,
      await this.reservations.findSeats(reservation.id),
    );
  }
}
