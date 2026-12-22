import type { INestApplication } from '@nestjs/common';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import {
  ERROR_CODES,
  INTERNAL_USER_HEADER,
  MeSchema,
} from '@ticketera/contracts';
import Redis from 'ioredis';
import request, { type Response } from 'supertest';
import { seedUsers } from '../src/auth/users.seed';
import { readConfig } from '../src/config';
import { GatewayDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';
import { createApp } from '../src/main';

const mockLogLines: string[] = [];
jest.mock('@ticketera/observability', () => {
  const observability = jest.requireActual<
    typeof import('@ticketera/observability')
  >('@ticketera/observability');
  return {
    ...observability,
    createLoggerParams(
      options: Parameters<typeof observability.createLoggerParams>[0],
    ) {
      return observability.createLoggerParams({
        ...options,
        destination: {
          write: (line: string) => {
            mockLogLines.push(line);
          },
        },
      });
    },
  };
});

function sessionCookie(response: Response): string {
  return (response.headers['set-cookie'] as unknown as string[])[0].split(
    ';',
  )[0];
}

describe('rate limit de gateway', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let client: Redis | undefined;
  let app: INestApplication | undefined;
  let gateway: ReturnType<typeof request>;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('gateway_db')
      .start();
    redis = await new RedisContainer('redis:7-alpine').start();
    client = new Redis(redis.getConnectionUrl());
    const config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: redis.getConnectionUrl(),
      EVENTOS_URL: 'http://127.0.0.1:1',
      RESERVAS_URL: 'http://localhost:4002',
      ENTRADAS_AVISOS_URL: 'http://localhost:4003',
      JWT_SECRET: 'clave-exclusiva-de-pruebas-del-rate-limit',
      FIXED_LOGIN_ENABLED: 'true',
      FIXED_USER_1_PASSWORD: 'prueba-ana',
      FIXED_USER_2_PASSWORD: 'prueba-bruno',
      RATE_LIMIT_GUEST: '2/600',
      RATE_LIMIT_LOGIN: '2/600',
      RATE_LIMIT_READ: '1/600',
      TRUST_PROXY: 'false',
    });
    app = await createApp(config);
    const db = app.get(GatewayDatabase);
    await migrateDatabase(db);
    await seedUsers(db, config);
    await app.init();
    gateway = request(app.getHttpServer());
  }, 120_000);

  beforeEach(async () => {
    await client?.flushdb();
  });

  afterAll(async () => {
    try {
      client?.disconnect();
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  }, 30_000);

  it('aísla el límite por sesión verificada y comparte la cuota anónima por socket', async () => {
    for (let i = 0; i < 3; i++) await gateway.get('/health/ready').expect(200);
    expect(await client!.keys('rl:*')).toEqual([]);

    const [first, second] = await Promise.all([
      gateway.post('/auth/guest').expect(201),
      gateway.post('/auth/guest').expect(201),
    ]);
    const third = await gateway.post('/auth/guest').expect(429);
    const retryAfter = Number(third.get('Retry-After'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(600);
    expect(third.body).toEqual({
      error: {
        code: 'rate_limited',
        message: ERROR_CODES.rate_limited.message.replace(
          'N',
          String(retryAfter),
        ),
        retryAfterSeconds: retryAfter,
      },
    });
    const firstUser = MeSchema.parse(first.body).user;
    const secondUser = MeSchema.parse(second.body).user;
    await gateway
      .post('/auth/guest')
      .set('x-forwarded-for', '1.2.3.4')
      .set(INTERNAL_USER_HEADER, firstUser.id)
      .expect(429);
    expect(await client!.keys('rl:guest:ip:*')).toHaveLength(1);

    const firstCookie = sessionCookie(first);
    const secondCookie = sessionCookie(second);
    await gateway.get('/me').set('Cookie', firstCookie).expect(200, first.body);
    await gateway
      .get('/me')
      .set('Cookie', firstCookie)
      .set(INTERNAL_USER_HEADER, secondUser.id)
      .expect(429);
    await gateway
      .get('/me')
      .set('Cookie', secondCookie)
      .expect(200, second.body);
    expect(await client!.keys(`rl:read:u:${firstUser.id}:*`)).toHaveLength(1);
    expect(await client!.keys(`rl:read:u:${secondUser.id}:*`)).toHaveLength(1);
  });

  it('limita la creación de invitados por IP al encadenar cookies', async () => {
    const first = await gateway.post('/auth/guest').expect(201);
    const second = await gateway
      .post('/auth/guest')
      .set('Cookie', sessionCookie(first))
      .expect(201);

    await gateway
      .post('/auth/guest')
      .set('Cookie', sessionCookie(second))
      .expect(429)
      .expect('Retry-After', /^[1-9]\d*$/);
  });

  it('limita los intentos de login por IP al encadenar cookies de invitado', async () => {
    const login = (guest: Response) =>
      gateway
        .post('/auth/login')
        .set('Cookie', sessionCookie(guest))
        .send({ email: 'ana@demo.local', password: 'contraseña-incorrecta' });

    const first = await gateway.post('/auth/guest').expect(201);
    await login(first).expect(401);
    const second = await gateway
      .post('/auth/guest')
      .set('Cookie', sessionCookie(first))
      .expect(201);
    await login(second).expect(401);

    // Renueva la cuota de invitados para emitir otra cookie durante la prueba de login.
    await client!.del(...(await client!.keys('rl:guest:ip:*')));
    const third = await gateway
      .post('/auth/guest')
      .set('Cookie', sessionCookie(second))
      .expect(201);
    await login(third)
      .expect(429)
      .expect('Retry-After', /^[1-9]\d*$/);
  });

  it('permite el pedido y registra un warn si Redis está detenido', async () => {
    client?.disconnect();
    await redis?.stop();
    redis = undefined;
    mockLogLines.length = 0;
    await gateway.post('/auth/guest').expect(201);
    const logs = mockLogLines.map(
      (line) => JSON.parse(line) as { level: string },
    );
    expect(logs.filter((log) => log.level === 'warn')).toHaveLength(1);
  }, 30_000);
});
