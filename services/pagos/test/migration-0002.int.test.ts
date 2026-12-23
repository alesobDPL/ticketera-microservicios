import { randomUUID } from 'node:crypto';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { PagosDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';
import * as chargesMigration from '../src/db/migrations/0001_charges';
import * as resilienceMigration from '../src/db/migrations/0002_resilience';

jest.setTimeout(120_000);

describe('Migración 0002 de pagos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let db: PagosDatabase;
  let migrator: Migrator;
  let chargeId: string;
  let before: Record<string, unknown> | undefined;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    db = new PagosDatabase(postgres.getConnectionUri());
    migrator = new Migrator({
      db,
      provider: {
        getMigrations: async () => ({
          '0001_charges': chargesMigration,
          '0002_resilience': resilienceMigration,
        }),
      },
    });
    const { error } = await migrator.migrateTo('0001_charges');
    if (error) throw error;

    chargeId = randomUUID();
    await db
      .insertInto('charges')
      .values({
        id: chargeId,
        reservation_id: randomUUID(),
        user_id: randomUUID(),
        amount_clp: 1500,
        status: 'APPROVED',
        provider_charge_id: 'prov-f3-era',
        attempts: 1,
        correlation_id: randomUUID(),
      })
      .execute();
    before = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', chargeId)
      .executeTakeFirstOrThrow();

    await migrateDatabase(db);
  });

  afterAll(async () => {
    try {
      await db?.destroy();
    } finally {
      await postgres?.stop();
    }
  });

  it('conserva sin cambios la fila de un cobro de la era F3 tras migrar', async () => {
    const after = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(after).toEqual({
      ...before,
      void_requested_at: null,
      voided_at: null,
    });
  });

  it('rechaza un refunds.charge_id duplicado', async () => {
    await db
      .insertInto('refunds')
      .values({
        id: randomUUID(),
        charge_id: chargeId,
        status: 'REQUESTED',
        correlation_id: randomUUID(),
      })
      .execute();

    await expect(
      db
        .insertInto('refunds')
        .values({
          id: randomUUID(),
          charge_id: chargeId,
          status: 'REQUESTED',
          correlation_id: randomUUID(),
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('rechaza un refunds.status fuera de la lista permitida', async () => {
    await expect(
      sql`update refunds set status = 'INVALID' where charge_id = ${chargeId}`.execute(
        db,
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'refunds_status_check',
    });
  });

  it('restaura el esquema F3 al bajar la migración 0002', async () => {
    const { error } = await migrator.migrateTo('0001_charges');
    expect(error).toBeUndefined();

    const columns = await sql<{ column_name: string }>`
      select column_name from information_schema.columns
      where table_name = 'charges' and column_name in ('void_requested_at', 'voided_at')
    `.execute(db);
    expect(columns.rows).toEqual([]);

    const refundsTable = await sql<{ to_regclass: string | null }>`
      select to_regclass('refunds') as to_regclass
    `.execute(db);
    expect(refundsTable.rows[0]?.to_regclass).toBeNull();

    const remaining = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(remaining).toMatchObject({ id: chargeId, status: 'APPROVED' });

    // Deja la base en el estado final esperado por el resto de la suite.
    const redo = await migrator.migrateToLatest();
    expect(redo.error).toBeUndefined();
  });
});
