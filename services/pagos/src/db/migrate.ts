import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import type { Database } from './database';
import * as chargesMigration from './migrations/0001_charges';
import * as resilienceMigration from './migrations/0002_resilience';

export async function migrateDatabase(db: Kysely<Database>): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: {
      getMigrations: async () => ({
        '0001_charges': chargesMigration,
        '0002_resilience': resilienceMigration,
      }),
    },
  });
  const { error } = await migrator.migrateToLatest();
  if (error) {
    throw new Error('Falló la migración de pagos_db', { cause: error });
  }
}
