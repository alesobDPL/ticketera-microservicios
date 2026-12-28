import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MESSAGE_TYPES,
  PAYMENTS_CHARGE_DEMO_ROUTING_KEY,
  type InternalCreateHoldRequest,
  type InternalPayRequest,
  type Reservation,
  type ReservationResponse,
} from '@ticketera/contracts';
import {
  buildEnvelope,
  writeOutbox,
  type DemoTelemetry,
} from '@ticketera/messaging';
import type { Transaction } from 'kysely';
import {
  readPaymentWindowSeconds,
  RESERVAS_CONFIG,
  type ReservasConfig,
} from '../config';
import { ReservasDatabase, type Database } from '../db/database';
import { AvailabilityCache } from '../seats/availability.cache';
import { releaseSeats, SeatsRepository } from '../seats/seats.repository';
import {
  handleClientLockFailure,
  handleExpireFailure,
  handleHoldFailure,
  ReservationError,
} from './errors';
import { decidePay } from './pay-rules';
import { ReservationsRepository } from './reservations.repository';
import { expireReservation } from '../sweep/expire-reservation';
import { DEMO_TELEMETRY } from '../telemetry';

export function computeTotal(priceClp: number, seatCount: number): number {
  if (!Number.isInteger(seatCount) || seatCount < 1) {
    throw new RangeError(
      'La cantidad de asientos debe ser un entero positivo.',
    );
  }
  return priceClp * seatCount;
}

type StoredReservation = Omit<
  Reservation,
  'expiresAt' | 'seats' | 'confirmedAt'
> & {
  expiresAt: Date;
  confirmedAt: Date | null;
};

function reservationResponse(
  reservation: StoredReservation,
  seats: Reservation['seats'],
): ReservationResponse {
  return {
    reservation: {
      ...reservation,
      expiresAt: reservation.expiresAt.toISOString(),
      confirmedAt:
        reservation.confirmedAt === null
          ? null
          : reservation.confirmedAt.toISOString(),
      seats,
    },
  };
}

@Injectable()
export class ReservationsService {
  private readonly logger = new Logger(ReservationsService.name);
  private readonly paymentWindowSeconds = readPaymentWindowSeconds();

  constructor(
    private readonly db: ReservasDatabase,
    @Inject(RESERVAS_CONFIG) private readonly config: ReservasConfig,
    private readonly reservations: ReservationsRepository,
    private readonly seats: SeatsRepository,
    private readonly availability: AvailabilityCache,
    @Inject(DEMO_TELEMETRY) private readonly telemetry: DemoTelemetry,
  ) {}

  async hold(
    userId: string,
    request: InternalCreateHoldRequest,
    correlationId: string,
  ): Promise<ReservationResponse> {
    const { eventId, seatIds, event } = request;
    // Con el tope apagado no hay turno ni cuenta, y la clave no se guarda.
    let clientKey: string | null = null;
    if (this.config.SEATS_PER_IP_MAX > 0) {
      // Nunca se omite el tope en silencio.
      if (!request.clientKey) {
        throw new ReservationError({ code: 'invalid_request' });
      }
      clientKey = request.clientKey;
    }
    for (;;) {
      let response: ReservationResponse;
      try {
        response = await this.db
          .transaction()
          .setIsolationLevel('read committed')
          .execute(async (trx) => {
            // Antes de bloquear asientos, para no provocar interbloqueos.
            if (clientKey !== null) {
              await this.checkClientCap(
                trx,
                clientKey,
                userId,
                eventId,
                seatIds.length,
              );
            }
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
              clientKey,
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
      const labels = response.reservation.seats.map(({ label }) => label);
      this.telemetry.trace({
        correlationId,
        userId,
        step: 'reservas',
        status: 'started',
        detail: `Asientos ${labels.join(', ')} retenidos`,
        reservationId: response.reservation.id,
      });
      await this.availability.invalidate([eventId]);
      return response;
    }
  }

  private async checkClientCap(
    trx: Transaction<Database>,
    clientKey: string,
    userId: string,
    eventId: string,
    requested: number,
  ): Promise<void> {
    await this.reservations
      .lockClient(trx, clientKey)
      .catch(handleClientLockFailure);
    // Sentencia aparte: solo una nueva ve lo que confirmó quien tenía el turno.
    const taken = await this.reservations.countClientSeats(trx, clientKey);
    if (taken + requested <= this.config.SEATS_PER_IP_MAX) return;

    // Con una retención activa, `web` la recupera en vez de ver el tope.
    const reservationId = await this.reservations.findBlockingId(
      userId,
      eventId,
      trx,
    );
    throw new ReservationError(
      reservationId
        ? { code: 'active_hold_exists', reservationId }
        : { code: 'ip_seat_limit' },
    );
  }

  async getActive(
    userId: string,
    eventId: string,
  ): Promise<ReservationResponse> {
    return this.withSeats(await this.reservations.findActive(userId, eventId));
  }

  async getById(userId: string, id: string): Promise<ReservationResponse> {
    const found = await this.reservations.findById(userId, id);
    if (!found) {
      throw new ReservationError({ code: 'reservation_not_found' });
    }
    const { correlationId, ...reservation } = found;
    const response = await this.withSeats(reservation);
    this.logger.debug({ correlationId, reservationId: id });
    return response;
  }

  async pay(
    userId: string,
    id: string,
    receivedKey: string,
    request: InternalPayRequest,
  ): Promise<ReservationResponse> {
    const { response, message } = await this.db
      .transaction()
      .setIsolationLevel('read committed')
      .execute(async (trx) => {
        const locked = await this.reservations.lockById(trx, userId, id);
        if (!locked) {
          throw new ReservationError({ code: 'reservation_not_found' });
        }
        const { correlationId, storedKey, expired, ...reservation } = locked;
        const { status } = reservation;
        const decision = decidePay({ status, expired, storedKey, receivedKey });
        if (decision !== 'start') {
          this.logger.debug({
            correlationId,
            reservationId: id,
            status,
            decision,
          });
        }
        if (decision === 'expired' || decision === 'conflict') {
          throw new ReservationError({
            code:
              decision === 'expired'
                ? 'reservation_expired'
                : 'payment_already_started',
            reservationId: id,
            status,
          });
        }
        const seats = await this.reservations.findSeats(id, trx);
        if (decision === 'same') {
          return { response: reservationResponse(reservation, seats) };
        }
        const pending = await this.reservations.startPayment(
          trx,
          id,
          receivedKey,
          this.paymentWindowSeconds,
        );
        const envelope = buildEnvelope({
          type: MESSAGE_TYPES.PAYMENTS_CHARGE,
          correlationId,
          payload: {
            reservationId: id,
            userId,
            amount: reservation.totalClp,
            demoFault: request.demoFault,
          },
        });
        // Los cobros con falla van a su propia cola y no frenan a los demás.
        await writeOutbox(
          trx,
          envelope,
          request.demoFault === 'none'
            ? undefined
            : { routingKey: PAYMENTS_CHARGE_DEMO_ROUTING_KEY },
        );
        return {
          response: reservationResponse(pending, seats),
          message: envelope,
        };
      });
    if (message) {
      this.telemetry.trace({
        correlationId: message.correlationId,
        userId,
        step: 'reservas',
        status: 'ok',
        detail: 'Saga iniciada: payments.charge al outbox',
        reservationId: id,
      });
      this.logger.log({
        correlationId: message.correlationId,
        reservationId: id,
        messageId: message.messageId,
        type: message.type,
      });
    }
    return response;
  }

  async release(userId: string, id: string): Promise<void> {
    const { eventId, message } = await this.db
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
        const message = buildEnvelope({
          type: MESSAGE_TYPES.RESERVATION_CANCELLED,
          correlationId: reservation.correlationId,
          payload: {
            reservationId: id,
            eventId: reservation.eventId,
            reason: 'released',
          },
        });
        await writeOutbox(trx, message);
        return { eventId: reservation.eventId, message };
      });
    this.telemetry.trace({
      correlationId: message.correlationId,
      userId,
      step: 'reservas',
      status: 'failed',
      detail: 'Asientos liberados por el comprador',
      reservationId: id,
    });
    this.logger.log({
      correlationId: message.correlationId,
      reservationId: id,
      messageId: message.messageId,
      type: message.type,
    });
    await this.availability.invalidate([eventId]);
  }

  async expireNow(userId: string, id: string): Promise<ReservationResponse> {
    const outcome = await this.db
      .transaction()
      .setIsolationLevel('read committed')
      .execute((trx) =>
        expireReservation(trx, { id, userId, ignoreDeadline: true }),
      )
      .catch(handleExpireFailure);

    switch (outcome.kind) {
      case 'not_found':
        throw new ReservationError({ code: 'reservation_not_found' });
      case 'not_expirable':
        throw new ReservationError({
          code: 'reservation_not_expirable',
          status: outcome.status,
        });
      case 'skipped':
        // Con `ignoreDeadline: true` no se usa SKIP LOCKED: en la práctica no
        // debería llegar aquí (el bloqueo se espera, no se omite).
        throw new ReservationError({
          code: 'reservation_not_expirable',
          status: 'HELD',
        });
      case 'already_expired':
        return this.withSeats(await this.reservations.findById(userId, id));
      case 'expired': {
        this.telemetry.trace(outcome.trace);
        this.logger.log({
          correlationId: outcome.envelope.correlationId,
          reservationId: id,
          messageId: outcome.envelope.messageId,
          type: outcome.envelope.type,
        });
        await this.availability.invalidate([outcome.eventId]);
        return this.withSeats(await this.reservations.findById(userId, id));
      }
    }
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
