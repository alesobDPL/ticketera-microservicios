import { randomUUID } from 'node:crypto';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import {
  createMessagingTables,
  dropMessagingTables,
  type MessagingDatabase,
} from '../src';

jest.setTimeout(120_000);

describe('Esquema de mensajería', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let db: Kysely<MessagingDatabase>;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
      .start();
    db = new Kysely<MessagingDatabase>({
      dialect: new PostgresDialect({
        pool: new Pool({ connectionString: postgres.getConnectionUri() }),
      }),
    });
    await createMessagingTables(db);
  });

  afterAll(async () => {
    try {
      await db?.destroy();
    } finally {
      await postgres?.stop();
    }
  });

  it('guarda el sobre JSONB en un mensaje pendiente con cero intentos', async () => {
    const messageId = randomUUID();
    const type = 'payments.charge';
    const correlationId = randomUUID();
    const createdAt = new Date();
    const envelope = {
      messageId,
      type,
      correlationId,
      causationId: correlationId,
      occurredAt: createdAt.toISOString(),
      payload: { reservationId: randomUUID() },
    };

    const message = await db
      .insertInto('outbox')
      .values({
        id: messageId,
        type,
        routing_key: type,
        payload: envelope,
        created_at: createdAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    expect(message).toEqual({
      id: messageId,
      type,
      routing_key: type,
      payload: envelope,
      created_at: createdAt,
      published_at: null,
      attempts: 0,
    });

    const types = await db
      .selectFrom('outbox')
      .select([
        sql<string>`pg_typeof(payload)::text`.as('payload'),
        sql<string>`pg_typeof(attempts)::text`.as('attempts'),
      ])
      .where('id', '=', messageId)
      .executeTakeFirstOrThrow();
    expect(types).toEqual({ payload: 'jsonb', attempts: 'integer' });
  });

  it('indexa created_at solo para mensajes pendientes de publicar', async () => {
    const { rows } = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes
      where schemaname = current_schema()
        and tablename = 'outbox'
        and indexname = 'outbox_unpublished_idx'
    `.execute(db);

    expect(rows).toEqual([
      { indexdef: expect.stringMatching(/\(created_at\) WHERE \(published_at IS NULL\)$/i) },
    ]);
  });

  it('rechaza el mismo message_id aunque cambie el tipo de mensaje', async () => {
    const message = {
      message_id: randomUUID(),
      type: 'payments.charge',
      processed_at: new Date(),
    };
    await expect(
      db.insertInto('processed_messages').values(message).returningAll().executeTakeFirst(),
    ).resolves.toEqual(message);

    await expect(
      db.insertInto('processed_messages').values({ ...message, type: 'payment.approved' }).execute(),
    ).rejects.toMatchObject({ code: '23505', constraint: 'processed_messages_pkey' });
  });

  it('elimina las dos tablas de mensajería', async () => {
    await dropMessagingTables(db);

    const tables = await db.introspection.getTables();
    expect(tables.map((table) => table.name)).not.toContain('outbox');
    expect(tables.map((table) => table.name)).not.toContain('processed_messages');
  });
});
