import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { ReservasDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';
import { seedSeats } from '../src/seats/seed';

jest.setTimeout(120_000);

const seedFile = resolve(__dirname, '../../../infra/seed/catalog.json');
const jazzId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a14';
const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';

describe('Seed de asientos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let db: ReservasDatabase;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    db = new ReservasDatabase(postgres.getConnectionUri());
    await migrateDatabase(db);
  });

  afterAll(async () => {
    try {
      await db?.destroy();
    } finally {
      await postgres?.stop();
    }
  });

  it('crea 112 asientos por evento y conserva la retención de F7 al repetirse', async () => {
    expect(await seedSeats(db, seedFile)).toEqual({ inserted: 448 });
    const seats = await db.selectFrom('event_seats').selectAll().execute();
    expect(seats).toHaveLength(448);
    expect(new Set(seats.map((seat) => seat.event_id)).size).toBe(4);
    for (const eventId of new Set(seats.map((seat) => seat.event_id))) {
      const eventSeats = seats.filter((seat) => seat.event_id === eventId);
      expect(eventSeats).toHaveLength(112);
      expect(new Set(eventSeats.map((seat) => seat.status))).toEqual(
        new Set([eventId === jazzId ? 'sold' : 'available']),
      );
    }
    expect(seats.some((seat) => seat.event_id === jazzId)).toBe(true);

    const reservationId = randomUUID();
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('reservations')
        .values({
          id: reservationId,
          user_id: randomUUID(),
          buyer_type: 'guest',
          buyer_name: 'Invitado',
          buyer_email: 'guest@demo.local',
          event_id: galaId,
          event_name: 'Gala de Verano',
          event_starts_at: new Date('2028-01-22T23:00:00Z'),
          price_clp: 18000,
          status: 'HELD',
          expires_at: new Date(Date.now() + 600_000),
          total_clp: 18000,
          correlation_id: randomUUID(),
        })
        .execute();
      await trx
        .updateTable('event_seats')
        .set({ status: 'held', reservation_id: reservationId })
        .where('event_id', '=', galaId)
        .where('seat_id', '=', 'F7')
        .execute();
      await trx
        .insertInto('reservation_seats')
        .values({
          reservation_id: reservationId,
          event_id: galaId,
          seat_id: 'F7',
          label: 'F7',
        })
        .execute();
    });

    expect(await seedSeats(db, seedFile)).toEqual({ inserted: 0 });
    const seat = await db
      .selectFrom('event_seats')
      .select(['status', 'reservation_id'])
      .where('event_id', '=', galaId)
      .where('seat_id', '=', 'F7')
      .executeTakeFirstOrThrow();
    expect(seat).toEqual({ status: 'held', reservation_id: reservationId });
  });
});
