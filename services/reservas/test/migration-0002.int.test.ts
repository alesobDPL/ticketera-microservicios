import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { ReservasDatabase } from '../src/db/database';
import * as reservationsMigration from '../src/db/migrations/0001_reservations';
import * as paymentsMigration from '../src/db/migrations/0002_payments';
import { seedSeats } from '../src/seats/seed';

jest.setTimeout(120_000);

function snapshot(db: ReservasDatabase) {
  return Promise.all([
    db.selectFrom('reservations').selectAll().orderBy('id').execute(),
    db
      .selectFrom('event_seats')
      .selectAll()
      .orderBy('event_id')
      .orderBy('seat_id')
      .execute(),
    db
      .selectFrom('reservation_seats')
      .selectAll()
      .orderBy('reservation_id')
      .orderBy('seat_id')
      .execute(),
  ]);
}

describe('Migración 0002 de reservas', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let db: ReservasDatabase;
  let migrator: Migrator;
  let before: Awaited<ReturnType<typeof snapshot>>;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    db = new ReservasDatabase(postgres.getConnectionUri());
    migrator = new Migrator({
      db,
      provider: {
        getMigrations: async () => ({
          '0001_reservations': reservationsMigration,
          '0002_payments': paymentsMigration,
        }),
      },
    });
    const { error } = await migrator.migrateTo('0001_reservations');
    if (error) throw error;

    await seedSeats(db, resolve(__dirname, '../../../infra/seed/catalog.json'));
    const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
    for (const seatId of ['F7', 'F8']) {
      const reservationId = randomUUID();
      await db
        .insertInto('reservations')
        .values({
          id: reservationId,
          user_id: randomUUID(),
          buyer_type: 'guest',
          buyer_name: 'Invitado',
          buyer_email: 'guest@demo.local',
          event_id: eventId,
          event_name: 'Gala de Verano',
          event_starts_at: new Date('2028-01-22T23:00:00Z'),
          price_clp: 18000,
          status: 'HELD',
          expires_at: new Date(Date.now() + 600_000),
          total_clp: 18000,
          correlation_id: randomUUID(),
        })
        .execute();
      await db
        .updateTable('event_seats')
        .set({ status: 'held', reservation_id: reservationId })
        .where('event_id', '=', eventId)
        .where('seat_id', '=', seatId)
        .execute();
      await db
        .insertInto('reservation_seats')
        .values({
          reservation_id: reservationId,
          event_id: eventId,
          seat_id: seatId,
          label: seatId,
        })
        .execute();
    }

    before = await snapshot(db);
    const upgrade = await migrator.migrateTo('0002_payments');
    if (upgrade.error) throw upgrade.error;
  });

  afterAll(async () => {
    try {
      await db?.destroy();
    } finally {
      await postgres?.stop();
    }
  });

  it('conserva todas las filas sembradas y las dos retenciones al migrar', async () => {
    const [reservations, seats, reservationSeats] = before;
    expect(reservations.map(({ status }) => status)).toEqual(['HELD', 'HELD']);
    expect(seats.filter(({ status }) => status === 'held')).toHaveLength(2);
    const sold = seats.filter(({ status }) => status === 'sold');
    expect(sold).toHaveLength(112);
    expect(sold.every(({ reservation_id }) => reservation_id === null)).toBe(true);
    expect(await snapshot(db)).toEqual([
      reservations.map((row) => ({
        ...row,
        idempotency_key: null,
        confirmed_at: null,
        status_reason: null,
        payment_rejection_reason: null,
        refund_status: null,
      })),
      seats,
      reservationSeats,
    ]);
  });

  it.each([
    { status: 'available', withReservation: true },
    { status: 'held', withReservation: false },
  ] as const)(
    'rechaza un asiento $status con referencia a reserva igual a $withReservation',
    async ({ status, withReservation }) => {
      const [reservation] = before[0];
      await expect(
        db
          .updateTable('event_seats')
          .set({ status, reservation_id: withReservation ? reservation.id : null })
          .where('reservation_id', '=', reservation.id)
          .execute(),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'event_seats_reservation_check',
      });
    },
  );

  it.each(['status_reason', 'payment_rejection_reason', 'refund_status'])(
    'rechaza un valor fuera de la lista de %s',
    async (column) => {
      const [reservation] = before[0];
      await expect(
        sql`update reservations set ${sql.ref(column)} = 'invalid' where id = ${reservation.id}`.execute(db),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: `reservations_${column}_check`,
      });
    },
  );

  it('acepta un asiento vendido con reserva y rechaza bajar a 0001 con esa venta', async () => {
    const [, reservation] = before[0];
    await db
      .updateTable('reservations')
      .set({ status: 'CONFIRMED', status_reason: 'confirmed' })
      .where('id', '=', reservation.id)
      .execute();
    const sale = await db
      .updateTable('event_seats')
      .set({ status: 'sold' })
      .where('reservation_id', '=', reservation.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(sale).toMatchObject({ status: 'sold', reservation_id: reservation.id });

    const { error } = await migrator.migrateDown();
    expect(error).toMatchObject({
      code: '23514',
      constraint: 'event_seats_reservation_check',
    });
    expect(
      await db
        .selectFrom('event_seats')
        .selectAll()
        .where('reservation_id', '=', reservation.id)
        .executeTakeFirstOrThrow(),
    ).toEqual(sale);
    expect((await migrator.getMigrations()).map(({ executedAt }) => executedAt))
      .toEqual([expect.any(Date), expect.any(Date)]);
  });
});
