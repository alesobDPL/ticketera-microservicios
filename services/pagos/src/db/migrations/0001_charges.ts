import {
  createMessagingTables,
  dropMessagingTables,
} from '@ticketera/messaging';
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('charges')
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('reservation_id', 'uuid', (column) => column.notNull().unique())
    .addColumn('user_id', 'uuid', (column) => column.notNull())
    .addColumn('amount_clp', 'integer', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('provider_charge_id', 'text')
    .addColumn('rejection_reason', 'text')
    .addColumn('attempts', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('last_error', 'text')
    .addColumn('correlation_id', 'text', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`now()`),
    )
    .addColumn('updated_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`now()`),
    )
    .addCheckConstraint(
      'charges_status_check',
      sql`status in ('PENDING', 'APPROVED', 'REJECTED')`,
    )
    .execute();

  await createMessagingTables(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await dropMessagingTables(db);
  await db.schema.dropTable('charges').execute();
}
