import { randomUUID } from 'node:crypto';
import { hash } from 'argon2';
import type { Insertable, Kysely } from 'kysely' with {
  'resolution-mode': 'import',
};
import type { GatewayConfig } from '../config';
import type { Database } from '../db/database';

const fixedUsers = [
  {
    email: 'ana@demo.local',
    name: 'Ana Demo',
    password: 'FIXED_USER_1_PASSWORD',
  },
  {
    email: 'bruno@demo.local',
    name: 'Bruno Demo',
    password: 'FIXED_USER_2_PASSWORD',
  },
] as const;

type NewUser = Insertable<Database['users']>;

async function upsertUsers(
  db: Kysely<Database>,
  users: NewUser[],
): Promise<void> {
  await db
    .insertInto('users')
    .values(users)
    .onConflict((conflict) =>
      conflict.column('email').doUpdateSet(({ ref }) => ({
        name: ref('excluded.name'),
        password_hash: ref('excluded.password_hash'),
      })),
    )
    .execute();
}

export async function seedUsers(
  db: Kysely<Database>,
  config: GatewayConfig,
): Promise<void> {
  const demoUsers = await Promise.all(
    fixedUsers.map(async ({ email, name, password }): Promise<NewUser> => {
      const value = config[password];
      return {
        id: randomUUID(),
        type: 'fixed',
        email,
        name,
        password_hash: value ? await hash(value) : null,
      };
    }),
  );
  const loadHash =
    config.LOAD_USERS_COUNT > 0
      ? await hash(config.LOAD_USERS_PASSWORD!)
      : null;

  await db.transaction().execute(async (trx) => {
    await upsertUsers(trx, demoUsers);
    const batchSize = 1_000;
    for (let start = 0; start < config.LOAD_USERS_COUNT; start += batchSize) {
      const users = Array.from(
        { length: Math.min(batchSize, config.LOAD_USERS_COUNT - start) },
        (_, index): NewUser => {
          const number = String(start + index + 1).padStart(3, '0');
          return {
            id: randomUUID(),
            type: 'fixed',
            name: `Usuario de carga ${number}`,
            email: `load-${number}@demo.local`,
            password_hash: loadHash,
          };
        },
      );
      await upsertUsers(trx, users);
    }
  });
}
