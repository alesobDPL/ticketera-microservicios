import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('charges')
    .addColumn('void_requested_at', 'timestamptz')
    .execute();
  await db.schema
    .alterTable('charges')
    .addColumn('voided_at', 'timestamptz')
    .execute();

  await db.schema
    .createTable('refunds')
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('charge_id', 'uuid', (column) =>
      column.notNull().unique().references('charges.id'),
    )
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('provider_refund_id', 'text')
    .addColumn('attempts', 'integer', (column) =>
      column.notNull().defaultTo(0),
    )
    .addColumn('last_error', 'text')
    .addColumn('correlation_id', 'text', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`now()`),
    )
    .addColumn('updated_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`now()`),
    )
    .addCheckConstraint(
      'refunds_status_check',
      sql`status in ('REQUESTED', 'DONE')`,
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('refunds').execute();
  await db.schema
    .alterTable('charges')
    .dropColumn('void_requested_at')
    .execute();
  await db.schema.alterTable('charges').dropColumn('voided_at').execute();
}
