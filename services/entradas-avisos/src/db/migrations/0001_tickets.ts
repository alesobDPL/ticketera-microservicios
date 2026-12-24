import { createMessagingTables, dropMessagingTables } from '@ticketera/messaging';
import { sql, type Kysely, type SqlBool } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('tickets')
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('reservation_id', 'uuid', (column) => column.notNull())
    .addColumn('seat_id', 'text', (column) => column.notNull())
    .addColumn('seat_label', 'text', (column) => column.notNull())
    .addColumn('owner_email', 'text', (column) => column.notNull())
    .addColumn('event_id', 'uuid', (column) => column.notNull())
    .addColumn('event_name', 'text', (column) => column.notNull())
    .addColumn('event_starts_at', 'timestamptz', (column) => column.notNull())
    .addColumn('code', 'text', (column) => column.notNull())
    .addColumn('signature', 'text', (column) => column.notNull())
    .addColumn('issued_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`now()`),
    )
    .addColumn('used_at', 'timestamptz')
    .addColumn('demo_expired', 'boolean', (column) =>
      column.notNull().defaultTo(false),
    )
    .addColumn('demo_expired_at', 'timestamptz')
    .addUniqueConstraint('tickets_reservation_seat_unique', [
      'reservation_id',
      'seat_id',
    ])
    .execute();

  await db.schema
    .createIndex('tickets_owner_issued_idx')
    .on('tickets')
    .columns(['owner_email', 'issued_at'])
    .execute();

  await db.schema
    .createTable('notifications')
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('reservation_id', 'uuid', (column) => column.notNull().unique())
    .addColumn('recipient', 'text', (column) => column.notNull())
    .addColumn('subject', 'text', (column) => column.notNull())
    .addColumn('body_text', 'text', (column) => column.notNull())
    .addColumn('body_html', 'text', (column) => column.notNull())
    .addColumn('status', 'text', (column) =>
      column.notNull().defaultTo('PENDING'),
    )
    .addColumn('attempts', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('last_error', 'text')
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`now()`),
    )
    .addColumn('sent_at', 'timestamptz')
    .addCheckConstraint(
      'notifications_status_check',
      sql`status in ('PENDING', 'SENT', 'FAILED')`,
    )
    .execute();

  await db.schema
    .createIndex('notifications_pending_idx')
    .on('notifications')
    .column('created_at')
    .where(sql<SqlBool>`status = 'PENDING'`)
    .execute();

  await createMessagingTables(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await dropMessagingTables(db);
  await db.schema.dropTable('notifications').execute();
  await db.schema.dropTable('tickets').execute();
}
