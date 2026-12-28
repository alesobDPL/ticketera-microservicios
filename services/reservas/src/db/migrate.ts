import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import type { Database } from './database';
import * as reservationsMigration from './migrations/0001_reservations';
import * as paymentsMigration from './migrations/0002_payments';
import * as clientKeyMigration from './migrations/0003_client_key';

export async function migrateDatabase(db: Kysely<Database>): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: {
      getMigrations: async () => ({
        '0001_reservations': reservationsMigration,
        '0002_payments': paymentsMigration,
        '0003_client_key': clientKeyMigration,
      }),
    },
  });
  const { error } = await migrator.migrateToLatest();
  if (error) {
    throw new Error('Falló la migración de reservas_db', { cause: error });
  }
}
