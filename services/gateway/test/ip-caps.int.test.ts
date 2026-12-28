import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import { ERROR_CODES } from '@ticketera/contracts';
import Redis from 'ioredis';
import request, { type Response } from 'supertest';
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

const secret = 'clave-exclusiva-de-pruebas-de-los-topes';
// Direcciones reservadas para documentación.
const ip = '192.0.2.10';
const otherIp = '192.0.2.11';
const event = {
  id: randomUUID(),
  name: 'Concierto',
  startsAt: '2028-01-01T20:00:00-03:00',
  priceClp: 18000,
  featured: true,
  venue: { id: randomUUID(), name: 'Teatro Central', city: 'Santiago' },
};
const detail = {
  event,
  layout: { rows: ['A'], seatsPerRow: 1, aisleAfter: 0 },
  seats: [{ seatId: 'A1', label: 'A1', row: 'A', number: 1 }],
};
const reservation = {
  reservation: {
    id: randomUUID(),
    eventId: event.id,
    status: 'HELD',
    seats: [{ seatId: 'A1', label: 'A1' }],
    totalClp: 18000,
    expiresAt: '2028-01-01T20:10:00-03:00',
    secondsLeft: 600,
  },
};

function apiError(code: keyof typeof ERROR_CODES) {
  return { error: { code, message: ERROR_CODES[code].message } };
}

function sessionCookie(response: Response): string {
  return (response.headers['set-cookie'] as unknown as string[])[0].split(
    ';',
  )[0];
}

// Las ventanas son fijas: evita que una prueba cruce de una a la siguiente.
async function freshWindow(seconds: number): Promise<void> {
  const left = seconds - ((Date.now() / 1000) % seconds);
  if (left < 5) await delay(left * 1000 + 50);
}

describe('topes globales y por IP de gateway', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let client: Redis | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;
  let forwarded: Array<{ method?: string; url?: string; body: string }> = [];
  let app: INestApplication | undefined;
  let openApp: INestApplication | undefined;
  let perIpApp: INestApplication | undefined;
  let gateway: ReturnType<typeof request>;
  let perIp: ReturnType<typeof request>;

  async function createGateway(env: NodeJS.ProcessEnv) {
    const url = `http://127.0.0.1:${(upstream!.address() as AddressInfo).port}`;
    const instance = await createApp(
      readConfig({
        DATABASE_URL: postgres!.getConnectionUri(),
        REDIS_URL: redis!.getConnectionUrl(),
        EVENTOS_URL: url,
        RESERVAS_URL: url,
        ENTRADAS_AVISOS_URL: url,
        JWT_SECRET: secret,
        TRUST_PROXY: 'true',
        LOG_LEVEL: 'trace',
        ...env,
      }),
    );
    await migrateDatabase(instance.get(GatewayDatabase));
    await instance.init();
    return instance;
  }

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('gateway_db')
      .start();
    redis = await new RedisContainer('redis:7-alpine').start();
    client = new Redis(redis.getConnectionUrl());
    upstream = createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8').on('data', (chunk: string) => {
        body += chunk;
      });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === `/events/${event.id}`)
          return res.end(JSON.stringify(detail));
        forwarded.push({ method: req.method, url: req.url, body });
        if (req.method === 'POST')
          return res.writeHead(201).end(JSON.stringify(reservation));
        return res.end(JSON.stringify(reservation));
      });
    });
    await new Promise<void>((resolve) =>
      upstream!.listen(0, '127.0.0.1', resolve),
    );
    app = await createGateway({
      RATE_LIMIT_GUEST: '2/600',
      RATE_LIMIT_WRITE: '2/600',
      RATE_LIMIT_WRITE_GLOBAL: '3/60',
      RATE_LIMIT_GUEST_DAILY: '3/86400',
    });
    gateway = request(app.getHttpServer());
    perIpApp = await createGateway({
      RATE_LIMIT_WRITE: '2/600',
      RATE_LIMIT_WRITE_IP: '3/60',
      RATE_LIMIT_WRITE_GLOBAL: '10/60',
    });
    perIp = request(perIpApp.getHttpServer());
  }, 120_000);

  beforeEach(async () => {
    forwarded = [];
    await client?.flushdb();
  });

  afterAll(async () => {
    try {
      client?.disconnect();
      await openApp?.close();
      await perIpApp?.close();
      await app?.close();
      upstream?.close();
      upstream?.closeAllConnections();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  }, 30_000);

  const enter = (address = ip) =>
    gateway.post('/auth/guest').set('X-Forwarded-For', address);
  // Una escritura que `gateway` rechaza en el controlador: cuenta sin llegar a `reservas`.
  const write = (cookie?: string) => {
    const call = gateway.delete('/reservations/x').set('X-Forwarded-For', ip);
    return cookie ? call.set('Cookie', cookie) : call;
  };
  const hold = (cookie: string, extra = {}) =>
    gateway
      .post('/reservations')
      .set('X-Forwarded-For', ip)
      .set('Cookie', cookie)
      .send({ eventId: event.id, seatIds: ['A1'], ...extra });

  it('suma las escrituras de todos y no cuenta las anónimas ni las ya rechazadas', async () => {
    await freshWindow(60);
    const first = sessionCookie(await enter().expect(201));
    const second = sessionCookie(await enter().expect(201));

    await write().expect(401);
    await write(first).expect(400);
    await write(first).expect(400);
    await write(first).expect(429);
    await write(second).expect(400);
    const rejected = await write(second).expect(429);

    const retryAfter = Number(rejected.get('Retry-After'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(rejected.body).toEqual({
      error: {
        code: 'rate_limited',
        message: ERROR_CODES.rate_limited.message.replace(
          'N',
          String(retryAfter),
        ),
        retryAfterSeconds: retryAfter,
      },
    });
    const keys = await client!.keys('rl:write_global:*');
    expect(keys).toEqual([expect.stringMatching(/^rl:write_global:\d+$/)]);
    expect(await client!.get(keys[0])).toBe('4');
  }, 30_000);

  it('limita las escrituras de una IP antes de gastar el cupo global', async () => {
    await freshWindow(60);
    const enterFrom = async (address: string) =>
      sessionCookie(
        await perIp
          .post('/auth/guest')
          .set('X-Forwarded-For', address)
          .expect(201),
      );
    const writeFrom = (cookie: string | undefined, address: string) => {
      const call = perIp
        .delete('/reservations/x')
        .set('X-Forwarded-For', address);
      return cookie ? call.set('Cookie', cookie) : call;
    };
    const first = await enterFrom(ip);
    const second = await enterFrom(ip);
    const third = await enterFrom(otherIp);

    await writeFrom(undefined, ip).expect(401);
    await writeFrom(first, ip).expect(400);
    await writeFrom(first, ip).expect(400);
    // Rechazado por el límite propio: no gasta el cupo de la IP.
    await writeFrom(first, ip).expect(429);
    await writeFrom(second, ip).expect(400);
    const rejected = await writeFrom(second, ip).expect(429);
    const retryAfter = Number(rejected.get('Retry-After'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(rejected.body).toEqual({
      error: {
        code: 'rate_limited',
        message: ERROR_CODES.rate_limited.message.replace(
          'N',
          String(retryAfter),
        ),
        retryAfterSeconds: retryAfter,
      },
    });
    await writeFrom(third, otherIp).expect(400);

    const [global] = await client!.keys('rl:write_global:*');
    expect(await client!.get(global)).toBe('4');
    const keys = await client!.keys('rl:write_ip:*');
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatch(/^rl:write_ip:[0-9a-f]{64}:\d+$/);
      expect(key).not.toContain('192.0.2');
    }
  }, 30_000);

  it('limita los invitados de una IP por día sin gastar el cupo con los ya rechazados', async () => {
    await freshWindow(86400);
    await freshWindow(600);
    await enter().expect(201);
    await enter().expect(201);
    await enter()
      .expect(429)
      .expect((response) => {
        expect(response.body.error.code).toBe('rate_limited');
      });
    const [daily] = await client!.keys('rl:guest_daily:*');
    expect(await client!.get(daily)).toBe('2');

    await client!.del(...(await client!.keys('rl:guest:ip:*')));
    await enter().expect(201);
    const rejected = await enter().expect(429);

    expect(rejected.body).toEqual(apiError('guest_limit_reached'));
    const retryAfter = Number(rejected.get('Retry-After'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(86400);
    await enter(otherIp).expect(201);
    const keys = await client!.keys('rl:guest_daily:*');
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatch(/^rl:guest_daily:ip:[0-9a-f]{64}:\d+$/);
      expect(Number(key.split(':').at(-1)) % 86400).toBe(0);
      expect(key).not.toContain('192.0.2');
    }
  }, 30_000);

  it('envía a reservas la clave que calcula gateway, no la del visitante, y no la registra', async () => {
    const cookie = sessionCookie(await enter().expect(201));
    const forged = 'f'.repeat(64);
    const clientKey = createHmac('sha256', secret)
      .update(`client-ip:v1:${ip}`)
      .digest('hex');
    mockLogLines.length = 0;

    await hold(cookie, { clientKey: forged }).expect(201);

    const sent = forwarded.filter(({ method }) => method === 'POST');
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body)).toMatchObject({ clientKey });
    expect(mockLogLines.length).toBeGreaterThan(0);
    const logs = mockLogLines.join('');
    expect(logs).not.toContain(clientKey);
    expect(logs).not.toContain(forged);
  });

  it('con los topes por defecto no cuenta nada', async () => {
    openApp = await createGateway({});
    const open = request(openApp.getHttpServer());
    const cookie = sessionCookie(
      await open.post('/auth/guest').set('X-Forwarded-For', ip).expect(201),
    );
    await open
      .delete('/reservations/x')
      .set('X-Forwarded-For', ip)
      .set('Cookie', cookie)
      .expect(400);
    expect(await client!.keys('rl:write_global:*')).toEqual([]);
    expect(await client!.keys('rl:write_ip:*')).toEqual([]);
    expect(await client!.keys('rl:guest_daily:*')).toEqual([]);
  });

  // Va al final: deja a la aplicación sin Redis.
  it('sin Redis rechaza invitados y escrituras, y deja pasar las lecturas', async () => {
    const cookie = sessionCookie(await enter().expect(201));
    client?.disconnect();
    await redis?.stop();
    redis = undefined;
    forwarded = [];
    mockLogLines.length = 0;

    const unavailable = apiError('limits_unavailable');
    await enter().expect(503, unavailable);
    await write(cookie).expect(503, unavailable);
    await hold(cookie).expect(503, unavailable);
    await perIp
      .delete('/reservations/x')
      .set('Cookie', cookie)
      .expect(503, unavailable);
    expect(forwarded).toEqual([]);
    await write().expect(401);
    await gateway.get('/me').set('Cookie', cookie).expect(200);
    await gateway
      .get(`/reservations/${reservation.reservation.id}`)
      .set('Cookie', cookie)
      .expect(200);

    const warnings = mockLogLines
      .map(
        (line) =>
          JSON.parse(line) as { level: string; req?: unknown; msg: string },
      )
      .filter((log) => log.msg.startsWith('Redis no responde'));
    expect(warnings.length).toBeGreaterThan(0);
    for (const warning of warnings) {
      expect(warning.level).toBe('warn');
      expect(JSON.stringify({ ...warning, req: undefined })).not.toContain(ip);
    }
  }, 30_000);
});
