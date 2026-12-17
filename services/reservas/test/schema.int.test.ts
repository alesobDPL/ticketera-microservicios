import { randomUUID } from 'node:crypto';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { sql } from 'kysely';
import { ReservasDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';

jest.setTimeout(120_000);

function reservation() {
  return {
    id: randomUUID(),
    user_id: randomUUID(),
    buyer_type: 'guest' as const,
    buyer_name: 'Invitado',
    buyer_email: 'guest@demo.local',
    event_id: randomUUID(),
    event_name: 'Gala de Verano',
    event_starts_at: new Date('2028-01-22T23:00:00Z'),
    price_clp: 18000,
    status: 'HELD' as const,
    expires_at: new Date('2028-01-22T22:10:00Z'),
    total_clp: 18000,
    correlation_id: randomUUID(),
  };
}

describe('Esquema de reservas', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let db: ReservasDatabase;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withCommand([
        'postgres',
        '-c',
        'default_transaction_isolation=serializable',
      ])
      .start();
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

  it.each(['HELD', 'PAYMENT_PENDING'] as const)(
    'rechaza otra reserva %s para el mismo usuario y evento',
    async (status) => {
      const hold = reservation();
      await db.insertInto('reservations').values(hold).execute();
      await expect(
        db
          .insertInto('reservations')
          .values({ ...hold, id: randomUUID(), status })
          .execute(),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'reservations_one_active_hold',
      });
    },
  );

  it('permite una reserva activa y otra cancelada para el mismo usuario y evento', async () => {
    const hold = reservation();
    await db.insertInto('reservations').values(hold).execute();
    await db
      .insertInto('reservations')
      .values({ ...hold, id: randomUUID(), status: 'CANCELLED' })
      .execute();
    const rows = await db
      .selectFrom('reservations')
      .select('status')
      .where('user_id', '=', hold.user_id)
      .orderBy('status')
      .execute();
    expect(rows).toEqual([{ status: 'CANCELLED' }, { status: 'HELD' }]);
  });

  it('rechaza un asiento retenido sin reserva', async () => {
    await expect(
      db
        .insertInto('event_seats')
        .values({
          event_id: randomUUID(),
          seat_id: 'F7',
          label: 'F7',
          status: 'held',
          reservation_id: null,
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rechaza un asiento retenido que apunta a una reserva inexistente', async () => {
    await expect(
      db
        .insertInto('event_seats')
        .values({
          event_id: randomUUID(),
          seat_id: 'F7',
          label: 'F7',
          status: 'held',
          reservation_id: randomUUID(),
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rechaza un asiento disponible que referencia una reserva', async () => {
    const hold = reservation();
    await db.insertInto('reservations').values(hold).execute();
    await expect(
      db
        .insertInto('event_seats')
        .values({
          event_id: hold.event_id,
          seat_id: 'F7',
          label: 'F7',
          status: 'available',
          reservation_id: hold.id,
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('acepta un asiento vendido con su reserva', async () => {
    const sale = { ...reservation(), status: 'CONFIRMED' as const };
    await db.insertInto('reservations').values(sale).execute();
    const seat = await db
      .insertInto('event_seats')
      .values({
        event_id: sale.event_id,
        seat_id: 'F7',
        label: 'F7',
        status: 'sold',
        reservation_id: sale.id,
      })
      .returning(['status', 'reservation_id'])
      .executeTakeFirstOrThrow();
    expect(seat).toEqual({ status: 'sold', reservation_id: sale.id });
  });

  it('rechaza el estado de reserva PAID', async () => {
    await expect(
      db
        .insertInto('reservations')
        .values({ ...reservation(), status: sql`'PAID'` })
        .execute(),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('aplica el aislamiento y los tiempos límite de PostgreSQL', async () => {
    const { rows } = await sql`
      select current_setting('transaction_isolation') as isolation,
             current_setting('lock_timeout') as lock_timeout,
             current_setting('statement_timeout') as statement_timeout,
             current_setting('idle_in_transaction_session_timeout') as idle_timeout
    `.execute(db);
    expect(rows).toEqual([
      {
        isolation: 'read committed',
        lock_timeout: '1s',
        statement_timeout: '2s',
        idle_timeout: '5s',
      },
    ]);
  });
});
