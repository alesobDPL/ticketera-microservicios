import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import {
  ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  SESSION_COOKIE,
} from '@ticketera/contracts';
import Redis from 'ioredis';
import request from 'supertest';
import { readConfig } from '../src/config';
import { DemoFaultReader } from '../src/demo/demo-fault.reader';
import { createApp } from '../src/main';
import { RateLimiter } from '../src/rate-limit/rate-limiter';

const secret = 'clave-exclusiva-de-pruebas-del-enfriamiento-de-cobros';

function buyer() {
  const id = randomUUID();
  const token = new JwtService({ secret }).sign(
    { sub: id, type: 'guest' },
    { expiresIn: 3600 },
  );
  return {
    id,
    cookie: `${SESSION_COOKIE}=${token}`,
    faultKey: `demo:fault:${id}`,
    claimKey: `demo:fault-charge:${id}`,
  };
}

const reservationBody = {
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

describe('enfriamiento de cobros con falla', () => {
  let redis: StartedRedisContainer | undefined;
  let client: Redis | undefined;
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;
  let forwarded: string[];

  beforeAll(async () => {
    redis = await new RedisContainer('redis:7-alpine').start();
    client = new Redis(redis.getConnectionUrl());
  }, 120_000);

  beforeEach(() => {
    forwarded = [];
  });

  async function startGateway(env: Record<string, string> = {}) {
    const server = createServer((req, res) => {
      forwarded.push(req.url ?? '');
      req.resume().on('end', () => {
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reservationBody));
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
        LOG_LEVEL: 'silent',
        ...env,
      }),
    );
    jest.spyOn(app.get(RateLimiter), 'retryAfter').mockResolvedValue(undefined);
    await app.init();
    return request(app.getHttpServer());
  }

  function pay(
    gateway: Awaited<ReturnType<typeof startGateway>>,
    user: ReturnType<typeof buyer>,
    reservationId: string,
    key: string = randomUUID(),
  ) {
    return gateway
      .post(`/reservations/${reservationId}/pay`)
      .set('Cookie', user.cookie)
      .set(IDEMPOTENCY_KEY_HEADER, key);
  }

  function expectRateLimited(response: request.Response, maximum = 10) {
    const seconds = Number(response.headers['retry-after']);
    expect(Number.isInteger(seconds)).toBe(true);
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(maximum);
    expect(response.body).toEqual({
      error: {
        code: 'rate_limited',
        message: ERROR_CODES.rate_limited.message.replace('N', String(seconds)),
        retryAfterSeconds: seconds,
      },
    });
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

  it.each(['fail', 'slow'])(
    'con la falla %s deja repetir la misma reserva y frena la siguiente',
    async (mode) => {
      const gateway = await startGateway();
      const user = buyer();
      const [first, second] = [randomUUID(), randomUUID()];
      const key = randomUUID();
      await client!.set(user.faultKey, mode);

      await pay(gateway, user, first, key).expect(202);
      expect(await client!.get(user.claimKey)).toBe(first);
      const ttl = await client!.ttl(user.claimKey);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(10);
      await pay(gateway, user, first, key).expect(202);
      await pay(gateway, user, first).expect(202);
      expect(forwarded).toHaveLength(3);

      expectRateLimited(await pay(gateway, user, second).expect(429));
      expect(forwarded).toHaveLength(3);
      expect(await client!.get(user.claimKey)).toBe(first);

      await gateway
        .post('/demo/faults')
        .set('Cookie', user.cookie)
        .send({ mode: 'none' })
        .expect(200);
      await pay(gateway, user, second).expect(202);
      expect(forwarded).toHaveLength(4);
    },
  );

  it('responde 202 a los dos pedidos de un doble clic', async () => {
    const gateway = await startGateway();
    const user = buyer();
    const reservationId = randomUUID();
    const key = randomUUID();
    await client!.set(user.faultKey, 'slow');

    const responses = await Promise.all([
      pay(gateway, user, reservationId, key),
      pay(gateway, user, reservationId, key),
    ]);
    expect(responses.map(({ status }) => status)).toEqual([202, 202]);
  });

  it('acepta una sola de dos reservas pagadas a la vez', async () => {
    const gateway = await startGateway();
    const user = buyer();
    await client!.set(user.faultKey, 'fail');

    const responses = await Promise.all([
      pay(gateway, user, randomUUID()),
      pay(gateway, user, randomUUID()),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([202, 429]);
    expect(forwarded).toHaveLength(1);
  });

  it('no afecta a otro usuario', async () => {
    const gateway = await startGateway();
    const [one, other] = [buyer(), buyer()];
    await client!.set(one.faultKey, 'fail');
    await client!.set(other.faultKey, 'fail');

    await pay(gateway, one, randomUUID()).expect(202);
    await pay(gateway, one, randomUUID()).expect(429);
    await pay(gateway, other, randomUUID()).expect(202);
  });

  it('no limita los pagos sin falla', async () => {
    const gateway = await startGateway();
    const user = buyer();

    await pay(gateway, user, randomUUID()).expect(202);
    await pay(gateway, user, randomUUID()).expect(202);
    expect(await client!.get(user.claimKey)).toBeNull();
  });

  it('vuelve a aceptar al cumplirse la espera que anuncia', async () => {
    const gateway = await startGateway({
      DEMO_FAULT_CHARGE_COOLDOWN_SECONDS: '2',
    });
    const user = buyer();
    const second = randomUUID();
    await client!.set(user.faultKey, 'fail');

    await pay(gateway, user, randomUUID()).expect(202);
    const rejected = await pay(gateway, user, second).expect(429);
    expectRateLimited(rejected, 2);
    await new Promise((resolve) =>
      setTimeout(resolve, Number(rejected.headers['retry-after']) * 1000 + 100),
    );
    await pay(gateway, user, second).expect(202);
  });

  it('con el valor 0 no hay límite', async () => {
    const gateway = await startGateway({
      DEMO_FAULT_CHARGE_COOLDOWN_SECONDS: '0',
    });
    const user = buyer();
    await client!.set(user.faultKey, 'fail');

    await pay(gateway, user, randomUUID()).expect(202);
    await pay(gateway, user, randomUUID()).expect(202);
    expect(await client!.get(user.claimKey)).toBeNull();
  });

  it('con Redis caído el pago pasa', async () => {
    // Puerto sin nadie escuchando.
    const gateway = await startGateway({ REDIS_URL: 'redis://127.0.0.1:1' });
    const user = buyer();

    await pay(gateway, user, randomUUID()).expect(202);
    // Redis cae entre la lectura de la falla y el turno de cobro.
    jest.spyOn(app!.get(DemoFaultReader), 'read').mockResolvedValue('fail');
    await pay(gateway, user, randomUUID()).expect(202);
    await pay(gateway, user, randomUUID()).expect(202);
    expect(forwarded).toHaveLength(3);
  });
});
