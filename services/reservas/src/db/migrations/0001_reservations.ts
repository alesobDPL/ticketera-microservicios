import { sql, type Kysely, type SqlBool } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('reservations')
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('user_id', 'uuid', (column) => column.notNull())
    .addColumn('buyer_type', 'text', (column) => column.notNull())
    .addColumn('buyer_name', 'text', (column) => column.notNull())
    .addColumn('buyer_email', 'text', (column) => column.notNull())
    .addColumn('event_id', 'uuid', (column) => column.notNull())
    .addColumn('event_name', 'text', (column) => column.notNull())
    .addColumn('event_starts_at', 'timestamptz', (column) => column.notNull())
    .addColumn('price_clp', 'integer', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('expires_at', 'timestamptz', (column) => column.notNull())
    .addColumn('total_clp', 'integer', (column) => column.notNull())
    .addColumn('correlation_id', 'text', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`now()`),
    )
    .addCheckConstraint(
      'reservations_buyer_type_check',
      sql`buyer_type in ('fixed', 'guest')`,
    )
    .addCheckConstraint(
      'reservations_status_check',
      sql`status in ('HELD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'DEMO_EXPIRED')`,
    )
    .execute();

  await db.schema
    .createIndex('reservations_one_active_hold')
    .on('reservations')
    .columns(['user_id', 'event_id'])
    .unique()
    .where(sql<SqlBool>`status in ('HELD', 'PAYMENT_PENDING')`)
    .execute();

  await db.schema
    .createIndex('reservations_status_expires_at_idx')
    .on('reservations')
    .columns(['status', 'expires_at'])
    .execute();

  await db.schema
    .createTable('event_seats')
    .addColumn('event_id', 'uuid', (column) => column.notNull())
    .addColumn('seat_id', 'text', (column) => column.notNull())
    .addColumn('label', 'text', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('reservation_id', 'uuid', (column) =>
      column.references('reservations.id'),
    )
    .addPrimaryKeyConstraint('event_seats_pkey', ['event_id', 'seat_id'])
    .addCheckConstraint(
      'event_seats_status_check',
      sql`status in ('available', 'held', 'sold')`,
    )
    .addCheckConstraint(
      'event_seats_reservation_check',
      sql`(status = 'held') = (reservation_id is not null)`,
    )
    .execute();

  await db.schema
    .createTable('reservation_seats')
    .addColumn('reservation_id', 'uuid', (column) =>
      column.notNull().references('reservations.id'),
    )
    .addColumn('event_id', 'uuid', (column) => column.notNull())
    .addColumn('seat_id', 'text', (column) => column.notNull())
    .addColumn('label', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('reservation_seats_pkey', [
      'reservation_id',
      'seat_id',
    ])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('reservation_seats').execute();
  await db.schema.dropTable('event_seats').execute();
  await db.schema.dropTable('reservations').execute();
}
