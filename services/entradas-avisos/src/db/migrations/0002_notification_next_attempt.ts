import { sql, type Kysely, type SqlBool } from 'kysely';

/**
 * Agrega `next_attempt_at` a `notifications`: nula para el primer intento,
 * o el momento a partir del cual una fila `PENDING` vuelve a ser elegible.
 * El despachador la usa tanto para la espera creciente entre reintentos
 * como para una ventana "en vuelo" mientras el correo se envía fuera de
 * cualquier transacción (ver NotificationDispatcher.claim).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .addColumn('next_attempt_at', 'timestamptz')
    .execute();

  await db.schema
    .createIndex('notifications_next_attempt_idx')
    .on('notifications')
    .column('next_attempt_at')
    .where(sql<SqlBool>`status = 'PENDING'`)
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('notifications_next_attempt_idx').execute();
  await db.schema.alterTable('notifications').dropColumn('next_attempt_at').execute();
}
