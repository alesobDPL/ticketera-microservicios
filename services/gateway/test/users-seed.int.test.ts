import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { verify } from 'argon2';
import { seedUsers } from '../src/auth/users.seed';
import { readConfig } from '../src/config';
import { GatewayDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';

describe('seed de usuarios de gateway', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let db: GatewayDatabase | undefined;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('gateway_db')
      .start();
    db = new GatewayDatabase(postgres.getConnectionUri());
    await migrateDatabase(db);
    await migrateDatabase(db);
  }, 120_000);

  afterAll(async () => {
    try {
      await db?.destroy();
    } finally {
      await postgres?.stop();
    }
  }, 30_000);

  it('es idempotente, actualiza las contraseñas y permite sembrar usuarios de carga', async () => {
    const config = readConfig({
      DATABASE_URL: postgres!.getConnectionUri(),
      REDIS_URL: 'redis://127.0.0.1:6379',
      EVENTOS_URL: 'http://127.0.0.1:1',
      RESERVAS_URL: 'http://localhost:4002',
      ENTRADAS_AVISOS_URL: 'http://localhost:4003',
      JWT_SECRET: 'clave-exclusiva-de-pruebas-de-semilla',
      FIXED_LOGIN_ENABLED: 'true',
      FIXED_USER_1_PASSWORD: 'prueba-ana',
      FIXED_USER_2_PASSWORD: 'prueba-bruno',
    });

    await seedUsers(db!, config);
    const selectFixed = () =>
      db!
        .selectFrom('users')
        .selectAll()
        .where('type', '=', 'fixed')
        .orderBy('email')
        .execute();
    const initial = await selectFixed();
    await seedUsers(db!, config);
    expect(
      (await selectFixed()).map(({ id, email }) => ({ id, email })),
    ).toEqual(initial.map(({ id, email }) => ({ id, email })));
    expect(initial.map(({ email }) => email)).toEqual([
      'ana@demo.local',
      'bruno@demo.local',
    ]);

    await seedUsers(db!, {
      ...config,
      FIXED_USER_1_PASSWORD: 'prueba-ana-nueva',
      LOAD_USERS_COUNT: 3,
      LOAD_USERS_PASSWORD: 'prueba-carga',
    });
    const [ana, , ...loadUsers] = await selectFixed();
    expect(await verify(ana.password_hash!, 'prueba-ana-nueva')).toBe(true);
    expect(await verify(ana.password_hash!, 'prueba-ana')).toBe(false);
    expect(loadUsers.map(({ email }) => email)).toEqual([
      'load-001@demo.local',
      'load-002@demo.local',
      'load-003@demo.local',
    ]);
    expect(
      new Set(loadUsers.map(({ password_hash }) => password_hash)).size,
    ).toBe(1);
    expect(await verify(loadUsers[0].password_hash!, 'prueba-carga')).toBe(
      true,
    );
  }, 15_000);
});
