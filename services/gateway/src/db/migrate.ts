import { createRequire } from 'node:module';
import type { Kysely } from 'kysely' with { 'resolution-mode': 'import' };
import type { Database } from './database';
import * as usersMigration from './migrations/0001_users';

const { Migrator } = createRequire(__filename)(
  'kysely/migration',
) as typeof import('kysely/migration', {
  with: { 'resolution-mode': 'import' },
});

export async function migrateDatabase(db: Kysely<Database>): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: {
      getMigrations: async () => ({ '0001_users': usersMigration }),
    },
  });
  const { error } = await migrator.migrateToLatest();
  if (error) {
    throw new Error('Falló la migración de gateway_db', { cause: error });
  }
}
