import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import { ERROR_CODES, MeSchema, SESSION_COOKIE } from '@ticketera/contracts';
import request from 'supertest';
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

const secret = 'clave-exclusiva-de-pruebas-de-sesion';
const unauthorized = {
  error: { code: 'unauthorized', message: ERROR_CODES.unauthorized.message },
};
const credentials = { email: 'ana@demo.local', password: 'prueba-ana' };

describe('sesión de gateway', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: INestApplication | undefined;
  let gateway: ReturnType<typeof request>;

  async function startGateway(fixedLogin: boolean) {
    if (!postgres || !redis)
      throw new Error('Faltan los contenedores de prueba.');
    const config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: redis.getConnectionUrl(),
      EVENTOS_URL: 'http://127.0.0.1:1',
      RESERVAS_URL: 'http://localhost:4002',
      ENTRADAS_AVISOS_URL: 'http://localhost:4003',
      JWT_SECRET: secret,
      FIXED_LOGIN_ENABLED: String(fixedLogin),
      FIXED_USER_1_PASSWORD: credentials.password,
      FIXED_USER_2_PASSWORD: 'prueba-bruno',
    });
    app = await createApp(config);
    const db = app.get(GatewayDatabase);
    await migrateDatabase(db);
    await seedUsers(db, config);
    await app.init();
    gateway = request(app.getHttpServer());
  }

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('gateway_db')
      .start();
    redis = await new RedisContainer('redis:7-alpine').start();
    await startGateway(true);
  }, 120_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  }, 30_000);

  it('crea un invitado, guarda su correo y permite consultar la sesión', async () => {
    const guest = await gateway.post('/auth/guest').expect(201);
    const { user } = MeSchema.parse(guest.body);
    expect(user.type).toBe('guest');
    const cookie = (guest.headers['set-cookie'] as unknown as string[])[0];
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=43200');
    expect(cookie).not.toContain('Secure');
    const stored = await app!
      .get(GatewayDatabase)
      .selectFrom('users')
      .select('email')
      .where('id', '=', user.id)
      .executeTakeFirstOrThrow();
    expect(stored.email).toBe(`guest-${user.id}@demo.local`);
    await gateway
      .get('/me')
      .set('Cookie', cookie.split(';')[0])
      .expect(200, guest.body);
    expect(mockLogLines.join('')).not.toContain(
      cookie.split(';')[0].split('=')[1],
    );
  });

  it('responde igual con contraseña incorrecta y correo desconocido', async () => {
    const successful = await gateway
      .post('/auth/login')
      .send(credentials)
      .expect(200);
    expect(MeSchema.parse(successful.body).user).toMatchObject({
      name: 'Ana Demo',
      type: 'fixed',
    });
    const unauthorizedLogin = {
      error: {
        code: 'invalid_credentials',
        message: ERROR_CODES.invalid_credentials.message,
      },
    };
    const wrongPassword = 'contraseña-incorrecta-de-prueba';
    await gateway
      .post('/auth/login')
      .send({ ...credentials, password: wrongPassword })
      .expect(401, unauthorizedLogin);
    await gateway
      .post('/auth/login')
      .send({ email: 'desconocido@demo.local', password: wrongPassword })
      .expect(401, unauthorizedLogin);
    const logs = mockLogLines.join('');
    expect(logs).not.toContain(credentials.password);
    expect(logs).not.toContain(wrongPassword);
    const cookie = (successful.headers['set-cookie'] as unknown as string[])[0];
    expect(logs).not.toContain(cookie.split(';')[0].split('=')[1]);
  });

  it('rechaza sesiones ausentes, firmadas con otra clave, vencidas o malformadas', async () => {
    await gateway.get('/me').expect(401, unauthorized);
    const payload = {
      sub: '82b411ff-6072-4da0-9a05-7352ad1756ea',
      type: 'guest',
    };
    const jwt = new JwtService({ secret });
    const tokens = [
      jwt.sign(payload, { secret: 'otra-clave-de-pruebas-distinta' }),
      jwt.sign(payload, { expiresIn: -1 }),
      jwt.sign({ ...payload, type: 'otro' }, { expiresIn: 60 }),
      jwt.sign(payload, { algorithm: 'HS384', expiresIn: 60 }),
      'basura',
    ];
    for (const token of tokens) {
      await gateway
        .get('/me')
        .set('Cookie', `${SESSION_COOKIE}=${token}`)
        .expect(401, unauthorized);
    }
  });

  it('borra la cookie al cerrar sesión', async () => {
    const response = await gateway.post('/auth/logout').expect(204);
    const cookie = (response.headers['set-cookie'] as unknown as string[])[0];
    expect(cookie).toContain(`${SESSION_COOKIE}=;`);
    expect(cookie).toContain('Max-Age=0');
    expect(cookie).toContain('Path=/');
  });

  it('responde 404 cuando el login fijo está apagado', async () => {
    await app?.close();
    app = undefined;
    await startGateway(false);
    await gateway
      .post('/auth/login')
      .send(credentials)
      .expect(404, {
        error: { code: 'not_found', message: ERROR_CODES.not_found.message },
      });
  }, 15_000);
});
