import { performance } from 'node:perf_hooks';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { sql } from 'kysely';
import { CatalogDatabase } from '../src/db/database';

jest.setTimeout(120_000);

let postgres: StartedPostgreSqlContainer | undefined;
let db: CatalogDatabase;

beforeAll(async () => {
  postgres = await new PostgreSqlContainer('postgres:17-alpine')
    .withDatabase('eventos_db')
    .start();
  db = new CatalogDatabase(postgres.getConnectionUri());
});

afterAll(async () => {
  try {
    await db?.destroy();
  } finally {
    await postgres?.stop();
  }
});

it('PostgreSQL cancela una consulta larga con statement_timeout de 1 s', async () => {
  await db.connection().execute(async (connection) => {
    const { rows } = await sql<{ statement_timeout: string }>`
      SHOW statement_timeout
    `.execute(connection);
    expect(rows).toEqual([{ statement_timeout: '1s' }]);

    const startedAt = performance.now();
    await expect(
      sql`SELECT pg_sleep(2)`.execute(connection),
    ).rejects.toMatchObject({
      code: '57014',
    });
    expect(performance.now() - startedAt).toBeLessThan(1_600);
  });
});

it('el cliente corta una consulta tras 1,5 s cuando el servidor permite más tiempo', async () => {
  await db.connection().execute(async (connection) => {
    await sql`SET statement_timeout TO '3s'`.execute(connection);
    try {
      const startedAt = performance.now();
      await expect(sql`SELECT pg_sleep(2)`.execute(connection)).rejects.toThrow(
        'Query read timeout',
      );
      const elapsed = performance.now() - startedAt;
      expect(elapsed).toBeGreaterThanOrEqual(1_250);
      expect(elapsed).toBeLessThan(2_000);
    } finally {
      await sql`RESET statement_timeout`.execute(connection);
    }
  });
});
