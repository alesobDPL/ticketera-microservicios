import { Injectable } from '@nestjs/common';
import type { AvailabilityCounts, SeatStates } from '@ticketera/contracts';
import { sql, type Transaction } from 'kysely';
import { ReservasDatabase, type Database } from '../db/database';

@Injectable()
export class SeatsRepository {
  constructor(private readonly db: ReservasDatabase) {}

  async getSeatStates(eventId: string): Promise<SeatStates> {
    const seats = await this.db
      .selectFrom('event_seats')
      .select(['seat_id as seatId', 'status'])
      .where('event_id', '=', eventId)
      .orderBy('seat_id')
      .execute();
    return { eventId, seats };
  }

  async getAvailability(): Promise<AvailabilityCounts> {
    const events = await this.db
      .selectFrom('event_seats')
      .select([
        'event_id as eventId',
        sql<number>`count(*)::int`.as('total'),
        sql<number>`(count(*) filter (where status = 'available'))::int`.as(
          'available',
        ),
      ])
      .groupBy('event_id')
      .orderBy('event_id')
      .execute();
    return { events };
  }

  lockSeats(trx: Transaction<Database>, eventId: string, seatIds: string[]) {
    return trx
      .selectFrom('event_seats')
      .select(['seat_id as seatId', 'label', 'status'])
      .where('event_id', '=', eventId)
      .where('seat_id', '=', sql<string>`any(${seatIds}::text[])`)
      .orderBy('seat_id')
      .forUpdate()
      .execute();
  }

  async holdSeats(
    trx: Transaction<Database>,
    reservationId: string,
    eventId: string,
    seats: { seatId: string; label: string }[],
  ): Promise<void> {
    await trx
      .insertInto('reservation_seats')
      .values(
        seats.map(({ seatId, label }) => ({
          reservation_id: reservationId,
          event_id: eventId,
          seat_id: seatId,
          label,
        })),
      )
      .execute();
    await trx
      .updateTable('event_seats')
      .set({ status: 'held', reservation_id: reservationId })
      .where('event_id', '=', eventId)
      .where(
        'seat_id',
        'in',
        seats.map(({ seatId }) => seatId),
      )
      .execute();
  }

  async sellSeats(
    trx: Transaction<Database>,
    reservationId: string,
    eventId: string,
  ): Promise<void> {
    await trx
      .selectFrom('event_seats')
      .select('seat_id')
      .where('event_id', '=', eventId)
      .where('reservation_id', '=', reservationId)
      .orderBy('seat_id')
      .forUpdate()
      .execute();
    await trx
      .updateTable('event_seats')
      .set({ status: 'sold' })
      .where('event_id', '=', eventId)
      .where('reservation_id', '=', reservationId)
      .where('status', '=', 'held')
      .execute();
  }
}

export async function releaseSeats(
  trx: Transaction<Database>,
  reservationId: string,
  eventId: string,
): Promise<void> {
  await trx
    .selectFrom('event_seats')
    .select('seat_id')
    .where('event_id', '=', eventId)
    .where('reservation_id', '=', reservationId)
    .orderBy('seat_id')
    .forUpdate()
    .execute();
  await trx
    .updateTable('event_seats')
    .set({ status: 'available', reservation_id: null })
    .where('event_id', '=', eventId)
    .where('reservation_id', '=', reservationId)
    .execute();
}
