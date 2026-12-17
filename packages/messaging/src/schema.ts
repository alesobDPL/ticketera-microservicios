import { sql, type Generated, type Kysely, type SqlBool } from 'kysely';

export type OutboxTable = {
  id: string;
  type: string;
  routing_key: string;
  payload: object;
  created_at: Generated<Date>;
  published_at: Date | null;
  attempts: Generated<number>;
};

export type ProcessedMessagesTable = {
  message_id: string;
  type: string;
  processed_at: Generated<Date>;
};

export interface MessagingDatabase {
  outbox: OutboxTable;
  processed_messages: ProcessedMessagesTable;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Cada servicio tiene su propio esquema de base de datos.
export async function createMessagingTables(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('outbox')
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('type', 'text', (column) => column.notNull())
    .addColumn('routing_key', 'text', (column) => column.notNull())
    .addColumn('payload', 'jsonb', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('published_at', 'timestamptz')
    .addColumn('attempts', 'integer', (column) => column.notNull().defaultTo(0))
    .execute();

  await db.schema
    .createIndex('outbox_unpublished_idx')
    .on('outbox')
    .column('created_at')
    .where(sql<SqlBool>`published_at is null`)
    .execute();

  await db.schema
    .createTable('processed_messages')
    .addColumn('message_id', 'uuid', (column) => column.primaryKey())
    .addColumn('type', 'text', (column) => column.notNull())
    .addColumn('processed_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Cada servicio tiene su propio esquema de base de datos.
export async function dropMessagingTables(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('processed_messages').execute();
  await db.schema.dropTable('outbox').execute();
}
