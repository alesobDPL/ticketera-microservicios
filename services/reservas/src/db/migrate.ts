import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import type { Database } from './database';
import * as reservationsMigration from './migrations/0001_reservations';

export async function migrateDatabase(db: Kysely<Database>): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: {
      getMigrations: async () => ({
        '0001_reservations': reservationsMigration,
      }),
    },
  });
  const { error } = await migrator.migrateToLatest();
  if (error) {
    throw new Error('Falló la migración de reservas_db', { cause: error });
  }
}
