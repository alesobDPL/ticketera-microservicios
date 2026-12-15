import type { Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('venues')
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('city', 'text', (column) => column.notNull())
    .addColumn('aisle_after', 'integer', (column) => column.notNull())
    .execute();

  await db.schema
    .createTable('events')
    .addColumn('id', 'uuid', (column) => column.primaryKey())
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('starts_at', 'timestamptz', (column) => column.notNull())
    .addColumn('venue_id', 'uuid', (column) =>
      column.notNull().references('venues.id'),
    )
    .addColumn('price_clp', 'integer', (column) => column.notNull())
    .addColumn('featured', 'boolean', (column) => column.notNull())
    .execute();

  await db.schema
    .createTable('seats')
    .addColumn('venue_id', 'uuid', (column) =>
      column.notNull().references('venues.id'),
    )
    .addColumn('seat_id', 'text', (column) => column.notNull())
    .addColumn('row', 'text', (column) => column.notNull())
    .addColumn('number', 'integer', (column) => column.notNull())
    .addColumn('label', 'text', (column) => column.notNull())
    .addPrimaryKeyConstraint('seats_pkey', ['venue_id', 'seat_id'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('seats').execute();
  await db.schema.dropTable('events').execute();
  await db.schema.dropTable('venues').execute();
}
