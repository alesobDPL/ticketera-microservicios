import { sql, type Kysely, type SqlBool } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('reservations')
    .addColumn('client_key', 'text')
    .execute();

  // Solo las reservas que cuentan para el tope de asientos por IP.
  await db.schema
    .createIndex('reservations_active_client_idx')
    .on('reservations')
    .column('client_key')
    .where(
      sql<SqlBool>`client_key is not null and status in ('HELD', 'PAYMENT_PENDING', 'CONFIRMED')`,
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('reservations_active_client_idx').execute();
  await db.schema.alterTable('reservations').dropColumn('client_key').execute();
}
