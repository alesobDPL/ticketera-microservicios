import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  HOLD_MINUTES,
  type InternalCreateHoldRequest,
} from '@ticketera/contracts';
import { sql, type Kysely, type Transaction } from 'kysely';
import { ReservasDatabase, type Database } from '../db/database';

const reservationColumns = [
  'id',
  'event_id as eventId',
  'status',
  'total_clp as totalClp',
  'expires_at as expiresAt',
  'status_reason as statusReason',
  'payment_rejection_reason as paymentRejectionReason',
  'refund_status as refundStatus',
  'confirmed_at as confirmedAt',
  sql<number>`case when status in ('HELD', 'PAYMENT_PENDING')
      then greatest(0, floor(extract(epoch from expires_at - now())))::int
      else 0 end`.as('secondsLeft'),
] as const;

@Injectable()
export class ReservationsRepository {
  constructor(private readonly db: ReservasDatabase) {}

  createHold(
    trx: Transaction<Database>,
    userId: string,
    request: InternalCreateHoldRequest,
    correlationId: string,
    totalClp: number,
    clientKey: string | null,
  ) {
    const { eventId, buyer, event } = request;
    return trx
      .insertInto('reservations')
      .values({
        id: randomUUID(),
        user_id: userId,
        buyer_type: buyer.type,
        buyer_name: buyer.name,
        buyer_email: buyer.email,
        event_id: eventId,
        event_name: event.name,
        event_starts_at: new Date(event.startsAt),
        price_clp: event.priceClp,
        status: 'HELD',
        expires_at: sql<Date>`now() + ${HOLD_MINUTES}::int * interval '1 minute'`,
        total_clp: totalClp,
        correlation_id: correlationId,
        client_key: clientKey,
      })
      .returning(reservationColumns)
      .executeTakeFirstOrThrow();
  }

  // Pone en fila los pedidos de una misma IP hasta el fin de la transacción.
  async lockClient(
    trx: Transaction<Database>,
    clientKey: string,
  ): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${clientKey}, 0))`.execute(
      trx,
    );
  }

  // Asientos retenidos o comprados: se cuentan, no hay contador que descuadrar.
  async countClientSeats(
    trx: Transaction<Database>,
    clientKey: string,
  ): Promise<number> {
    const { count } = await trx
      .selectFrom('reservation_seats')
      .innerJoin(
        'reservations',
        'reservations.id',
        'reservation_seats.reservation_id',
      )
      .select(sql<number>`count(*)::int`.as('count'))
      .where('reservations.client_key', '=', clientKey)
      .where('reservations.status', 'in', [
        'HELD',
        'PAYMENT_PENDING',
        'CONFIRMED',
      ])
      .executeTakeFirstOrThrow();
    return count;
  }

  findById(userId: string, id: string) {
    return this.db
      .selectFrom('reservations')
      .select(reservationColumns)
      .select('correlation_id as correlationId')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
  }

  findActive(userId: string, eventId: string) {
    return this.db
      .selectFrom('reservations')
      .select(reservationColumns)
      .where('event_id', '=', eventId)
      .where('user_id', '=', userId)
      .where((eb) =>
        eb.or([
          eb('status', '=', 'PAYMENT_PENDING'),
          eb.and([
            eb('status', '=', 'HELD'),
            eb('expires_at', '>', sql<Date>`now()`),
          ]),
        ]),
      )
      .executeTakeFirst();
  }

  async findBlockingId(
    userId: string,
    eventId: string,
    connection: Kysely<Database> = this.db,
  ): Promise<string | undefined> {
    const reservation = await connection
      .selectFrom('reservations')
      .select('id')
      .where('event_id', '=', eventId)
      .where('user_id', '=', userId)
      .where('status', 'in', ['HELD', 'PAYMENT_PENDING'])
      .executeTakeFirst();
    return reservation?.id;
  }

  findSeats(reservationId: string, connection: Kysely<Database> = this.db) {
    return connection
      .selectFrom('reservation_seats')
      .select(['seat_id as seatId', 'label'])
      .where('reservation_id', '=', reservationId)
      .orderBy('seat_id')
      .execute();
  }

  lockById(trx: Transaction<Database>, userId: string, id: string) {
    return trx
      .selectFrom('reservations')
      .select(reservationColumns)
      .select([
        'correlation_id as correlationId',
        'idempotency_key as storedKey',
        sql<boolean>`expires_at <= now()`.as('expired'),
      ])
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
  }

  startPayment(
    trx: Transaction<Database>,
    id: string,
    key: string,
    paymentWindowSeconds: number,
  ) {
    return trx
      .updateTable('reservations')
      .set({
        status: 'PAYMENT_PENDING',
        idempotency_key: key,
        expires_at: sql<Date>`now() + ${paymentWindowSeconds}::int * interval '1 second'`,
      })
      .where('id', '=', id)
      .returning(reservationColumns)
      .executeTakeFirstOrThrow();
  }

  async cancel(trx: Transaction<Database>, id: string): Promise<void> {
    await trx
      .updateTable('reservations')
      .set({ status: 'CANCELLED', status_reason: 'released' })
      .where('id', '=', id)
      .execute();
  }
}
