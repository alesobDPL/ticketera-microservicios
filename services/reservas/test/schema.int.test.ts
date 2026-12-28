import { randomUUID } from 'node:crypto';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { ReservasDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';
import * as reservationsMigration from '../src/db/migrations/0001_reservations';
import * as paymentsMigration from '../src/db/migrations/0002_payments';
import * as clientKeyMigration from '../src/db/migrations/0003_client_key';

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

describe('Migración 0003 de reservas', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let db: ReservasDatabase;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    db = new ReservasDatabase(postgres.getConnectionUri());
  });

  afterAll(async () => {
    try {
      await db?.destroy();
    } finally {
      await postgres?.stop();
    }
  });

  async function clientKeySchema() {
    const columns = await sql<{ is_nullable: string; data_type: string }>`
      select is_nullable, data_type from information_schema.columns
       where table_name = 'reservations' and column_name = 'client_key'
    `.execute(db);
    const indexes = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes
       where indexname = 'reservations_active_client_idx'
    `.execute(db);
    return { columns: columns.rows, indexes: indexes.rows };
  }

  it('se aplica sobre una base en 0002 con reservas y se revierte', async () => {
    const migrator = new Migrator({
      db,
      provider: {
        getMigrations: async () => ({
          '0001_reservations': reservationsMigration,
          '0002_payments': paymentsMigration,
          '0003_client_key': clientKeyMigration,
        }),
      },
    });
    expect((await migrator.migrateTo('0002_payments')).error).toBeUndefined();
    const hold = reservation();
    await db.insertInto('reservations').values(hold).execute();
    const stored = () =>
      db.selectFrom('reservations').selectAll().executeTakeFirstOrThrow();
    const before = await stored();

    await migrateDatabase(db);

    expect(await stored()).toEqual({ ...before, client_key: null });
    const { columns, indexes } = await clientKeySchema();
    expect(columns).toEqual([{ is_nullable: 'YES', data_type: 'text' }]);
    expect(indexes).toHaveLength(1);
    expect(indexes[0].indexdef).toContain('(client_key)');
    for (const text of [
      'client_key IS NOT NULL',
      'HELD',
      'PAYMENT_PENDING',
      'CONFIRMED',
    ])
      expect(indexes[0].indexdef).toContain(text);

    expect((await migrator.migrateDown()).error).toBeUndefined();
    expect(await clientKeySchema()).toEqual({ columns: [], indexes: [] });
    expect(await stored()).toEqual(before);
  });
});
