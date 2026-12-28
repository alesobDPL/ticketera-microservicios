import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import {
  CORRELATION_HEADER,
  ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_HEADER,
  SESSION_COOKIE,
  isCorrelationId,
} from '@ticketera/contracts';
import Redis from 'ioredis';
import request from 'supertest';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';
import { RateLimiter } from '../src/rate-limit/rate-limiter';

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
        destination: { write: (line: string) => mockLogLines.push(line) },
      });
    },
  };
});

const userId = randomUUID();
const key = randomUUID();
const reservation = {
  reservation: {
    id: randomUUID(),
    eventId: randomUUID(),
    status: 'PAYMENT_PENDING',
    seats: [{ seatId: 'A1', label: 'A1' }],
    totalClp: 18000,
    expiresAt: '2028-01-01T20:10:00-03:00',
    statusReason: null,
    paymentRejectionReason: null,
    refundStatus: null,
    confirmedAt: null,
    secondsLeft: 600,
  },
};
const path = `/reservations/${reservation.reservation.id}`;
const payPath = `${path}/pay`;
const faultKey = `demo:fault:${userId}`;
const secret = 'clave-exclusiva-de-pruebas-del-proxy-de-pago';
const token = new JwtService({ secret }).sign(
  { sub: userId, type: 'guest' },
  { expiresIn: 3600 },
);
const cookie = `${SESSION_COOKIE}=${token}`;

function apiError(code: keyof typeof ERROR_CODES) {
  return { error: { code, message: ERROR_CODES[code].message } };
}

describe('proxy de pago de reservas', () => {
  let redis: StartedRedisContainer | undefined;
  let client: Redis | undefined;
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;
  let headers: IncomingHttpHeaders | undefined;
  let forwardedBody: unknown;
  let forwardedCalls: Array<{
    method: string | undefined;
    url: string | undefined;
  }>;

  beforeAll(async () => {
    redis = await new RedisContainer('redis:7-alpine').start();
    client = new Redis(redis.getConnectionUrl());
  }, 120_000);

  beforeEach(async () => {
    await client!.del(faultKey);
    mockLogLines.length = 0;
    forwardedCalls = [];
    headers = undefined;
    forwardedBody = undefined;
  });

  async function startGateway(
    status = 202,
    body: unknown = reservation,
    delayMs = 0,
  ) {
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      headers = req.headers;
      forwardedCalls.push({ method: req.method, url: req.url });
      let input = '';
      req.setEncoding('utf8').on('data', (chunk: string) => {
        input += chunk;
      });
      req.on('end', () => {
        forwardedBody = input ? (JSON.parse(input) as unknown) : undefined;
        if (delayMs === 0)
          return res.writeHead(status).end(JSON.stringify(body));
        const timer = setTimeout(
          () => res.writeHead(status).end(JSON.stringify(body)),
          delayMs,
        );
        res.once('close', () => clearTimeout(timer));
      });
    });
    upstream = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    app = await createApp(
      readConfig({
        DATABASE_URL: 'postgres://gateway:demo@127.0.0.1:5432/gateway_db',
        REDIS_URL: redis!.getConnectionUrl(),
        JWT_SECRET: secret,
        EVENTOS_URL: url,
        RESERVAS_URL: url,
        ENTRADAS_AVISOS_URL: url,
        RESERVAS_TIMEOUT_MS: '500',
        LOG_LEVEL: 'debug',
      }),
    );
    jest.spyOn(app.get(RateLimiter), 'retryAfter').mockResolvedValue(undefined);
    await app.init();
    return request(app.getHttpServer());
  }

  afterEach(async () => {
    await app?.close();
    app = undefined;
    if (!upstream) return;
    const server = upstream;
    upstream = undefined;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  });

  afterAll(async () => {
    client?.disconnect();
    await redis?.stop();
  }, 30_000);

  it('exige sesión antes de pagar', async () => {
    const gateway = await startGateway();
    await gateway
      .post(payPath)
      .set(IDEMPOTENCY_KEY_HEADER, key)
      .expect(401, apiError('unauthorized'));
    expect(forwardedCalls).toEqual([]);
  });

  it('rechaza un id que no es UUID antes de llamar a reservas', async () => {
    const gateway = await startGateway();
    await gateway
      .post('/reservations/no-uuid/pay')
      .set('Cookie', cookie)
      .set(IDEMPOTENCY_KEY_HEADER, key)
      .expect(400, apiError('invalid_request'));
    expect(forwardedCalls).toEqual([]);
  });

  it('exige una clave de idempotencia UUID antes de llamar a reservas', async () => {
    const gateway = await startGateway();
    await gateway
      .post(payPath)
      .set('Cookie', cookie)
      .expect(400, apiError('idempotency_key_required'));
    await gateway
      .post(payPath)
      .set('Cookie', cookie)
      .set(IDEMPOTENCY_KEY_HEADER, 'no-uuid')
      .expect(400, apiError('idempotency_key_required'));
    expect(forwardedCalls).toEqual([]);
  });

  it('copia el modo de Redis y usa las cabeceras propias de gateway', async () => {
    const gateway = await startGateway();
    await client!.set(faultKey, 'fail');
    const clientCorrelationId = randomUUID();
    const response = await gateway
      .post(payPath)
      .set('Cookie', cookie)
      .set(IDEMPOTENCY_KEY_HEADER, key)
      .set(INTERNAL_USER_HEADER, randomUUID())
      .set(CORRELATION_HEADER, clientCorrelationId)
      .set('x-demo-fault', 'slow')
      .send({ demoFault: 'none' })
      .expect(202, reservation);

    expect(forwardedCalls).toEqual([{ method: 'POST', url: payPath }]);
    expect(forwardedBody).toEqual({ demoFault: 'fail' });
    expect(headers?.[INTERNAL_USER_HEADER]).toBe(userId);
    expect(headers?.[IDEMPOTENCY_KEY_HEADER]).toBe(key);
    expect(headers?.['content-type']).toBe('application/json');
    expect(headers?.[CORRELATION_HEADER]).toBe(response.get(CORRELATION_HEADER));
    expect(isCorrelationId(headers?.[CORRELATION_HEADER])).toBe(true);
    expect(headers?.[CORRELATION_HEADER]).not.toBe(clientCorrelationId);
    expect(headers).not.toHaveProperty('x-demo-fault');
    expect(headers).not.toHaveProperty('cookie');
    expect(await client!.get(faultKey)).toBe('fail');
  });

  it('descarta la cabecera y el cuerpo de demo del cliente si Redis no tiene la clave', async () => {
    const gateway = await startGateway();
    await gateway
      .post(payPath)
      .set('Cookie', cookie)
      .set(IDEMPOTENCY_KEY_HEADER, key)
      .set('x-demo-fault', 'fail')
      .send({ demoFault: 'slow' })
      .expect(202, reservation);
    expect(forwardedBody).toEqual({ demoFault: 'none' });
    expect(headers).not.toHaveProperty('x-demo-fault');
    expect(await client!.get(faultKey)).toBeNull();
  });

  it.each([
    [400, apiError('invalid_request')],
    [404, apiError('reservation_not_found')],
    [
      409,
      {
        error: {
          ...apiError('payment_already_started').error,
          status: 'PAYMENT_PENDING',
          reservationId: reservation.reservation.id,
        },
      },
    ],
    [
      409,
      {
        error: {
          ...apiError('reservation_expired').error,
          status: 'EXPIRED',
          reservationId: reservation.reservation.id,
        },
      },
    ],
  ] as const)('conserva el error %s de reservas %j', async (status, body) => {
    const gateway = await startGateway(status, body);
    await gateway
      .post(payPath)
      .set('Cookie', cookie)
      .set(IDEMPOTENCY_KEY_HEADER, key)
      .expect(status, body);
  });

  it('responde 503 si reservas supera el timeout', async () => {
    const gateway = await startGateway(202, reservation, 1500);
    await gateway
      .post(payPath)
      .set('Cookie', cookie)
      .set(IDEMPOTENCY_KEY_HEADER, key)
      .timeout({ deadline: 1200 })
      .expect(503, apiError('reservations_unavailable'));
    expect(forwardedCalls).toEqual([{ method: 'POST', url: payPath }]);
  });

  it('responde 503 si reservas devuelve 500', async () => {
    const gateway = await startGateway(500, {});
    await gateway
      .post(payPath)
      .set('Cookie', cookie)
      .set(IDEMPOTENCY_KEY_HEADER, key)
      .expect(503, apiError('reservations_unavailable'));
  });

  it('registra el sondeo exitoso de una reserva en debug', async () => {
    const gateway = await startGateway(200);
    const response = await gateway.get(path).set('Cookie', cookie).expect(200);
    const logs = mockLogLines.map(
      (line) => JSON.parse(line) as { level: string },
    );
    expect(logs).toContainEqual(
      expect.objectContaining({
        correlationId: response.get(CORRELATION_HEADER),
        level: 'debug',
        res: expect.objectContaining({ statusCode: 200 }),
      }),
    );
  });
});
