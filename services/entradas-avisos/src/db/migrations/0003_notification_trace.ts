import type { Kysely } from 'kysely';

/**
 * Agrega a `notifications` el comprador y la correlación de su compra, que el
 * despachador necesita para las trazas de la consola de demo. Nulas en las
 * filas anteriores y en los mensajes sin `userId`: se envían igual, sin traza.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .addColumn('user_id', 'uuid')
    .addColumn('correlation_id', 'uuid')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('notifications')
    .dropColumn('user_id')
    .dropColumn('correlation_id')
    .execute();
}
