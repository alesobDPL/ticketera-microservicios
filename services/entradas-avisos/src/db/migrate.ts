import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import type { Database } from './database';
import * as ticketsMigration from './migrations/0001_tickets';
import * as notificationNextAttemptMigration from './migrations/0002_notification_next_attempt';
import * as notificationTraceMigration from './migrations/0003_notification_trace';

export async function migrateDatabase(db: Kysely<Database>): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: {
      getMigrations: async () => ({
        '0001_tickets': ticketsMigration,
        '0002_notification_next_attempt': notificationNextAttemptMigration,
        '0003_notification_trace': notificationTraceMigration,
      }),
    },
  });
  const { error } = await migrator.migrateToLatest();
  if (error) {
    throw new Error('Falló la migración de entradas_db', { cause: error });
  }
}
