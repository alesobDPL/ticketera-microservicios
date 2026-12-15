import { resolve } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';

const passwords = {
  GATEWAY_DB_PASSWORD: 'test-gateway',
  EVENTOS_DB_PASSWORD: 'test-eventos',
  RESERVAS_DB_PASSWORD: 'test-reservas',
  PAGOS_DB_PASSWORD: 'test-pagos',
  ENTRADAS_DB_PASSWORD: 'test-entradas',
};

describe('Aislamiento de bases de datos por servicio', () => {
  let postgres: StartedPostgreSqlContainer;

  async function withClient<T>(
    database: string,
    user: string,
    password: string,
    run: (client: Client) => Promise<T>,
  ): Promise<T> {
    const client = new Client({
      host: postgres.getHost(),
      port: postgres.getPort(),
      database,
      user,
      password,
    });

    try {
      await client.connect();
      return await run(client);
    } finally {
      await client.end();
    }
  }

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('postgres')
      .withUsername('postgres')
      .withPassword('test-postgres')
      .withEnvironment(passwords)
      .withCopyFilesToContainer([
        {
          source: resolve(__dirname, '../postgres/init/01-create-databases.sh'),
          target: '/docker-entrypoint-initdb.d/01-create-databases.sh',
        },
      ])
      .start();
  }, 300_000);

  afterAll(async () => {
    await postgres?.stop();
  }, 30_000);

  it('crea las cinco bases de servicio', async () => {
    const databases = await withClient(
      postgres.getDatabase(),
      postgres.getUsername(),
      postgres.getPassword(),
      (client) => client.query<{ datname: string }>('SELECT datname FROM pg_database'),
    );

    expect(databases.rows.map(({ datname }) => datname)).toEqual(
      expect.arrayContaining(['gateway_db', 'eventos_db', 'reservas_db', 'pagos_db', 'entradas_db']),
    );
  });

  it('permite a eventos crear tablas en su propia base', async () => {
    const result = await withClient('eventos_db', 'eventos', passwords.EVENTOS_DB_PASSWORD, (client) =>
      client.query('CREATE TABLE isolation_check (id integer PRIMARY KEY)'),
    );

    expect(result.command).toBe('CREATE');
  });

  it.each([
    ['eventos', 'gateway_db', passwords.EVENTOS_DB_PASSWORD],
    ['gateway', 'reservas_db', passwords.GATEWAY_DB_PASSWORD],
  ])('deniega la conexión de %s a la base %s con SQLSTATE 42501', async (user, database, password) => {
    await expect(
      withClient(database, user, password, (client) => client.query('SELECT 1')),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
