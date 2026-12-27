import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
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
  DemoFaultResponseSchema,
  ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_HEADER,
  MeSchema,
} from '@ticketera/contracts';
import Redis from 'ioredis';
import request from 'supertest';
import { readConfig } from '../src/config';
import { GatewayDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';
import { createApp } from '../src/main';

const reservationId = randomUUID();
const confirmedId = randomUUID();

function reservation(id: string, status: 'PAYMENT_PENDING' | 'EXPIRED') {
  return {
    reservation: {
      id,
      eventId: randomUUID(),
      status,
      seats: [{ seatId: 'A1', label: 'A1' }],
      totalClp: 18000,
      expiresAt: '2028-01-01T20:10:00-03:00',
      statusReason: status === 'EXPIRED' ? 'hold_expired' : null,
      paymentRejectionReason: null,
      refundStatus: null,
      confirmedAt: null,
      secondsLeft: 0,
    },
  };
}

function apiError(code: keyof typeof ERROR_CODES) {
  return { error: { code, message: ERROR_CODES[code].message } };
}

interface ForwardedCall {
  url: string;
  headers: IncomingHttpHeaders;
  body: unknown;
}

interface Buyer {
  id: string;
  cookie: string;
}

describe('rutas demo de gateway', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let client: Redis | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;
  let app: INestApplication | undefined;
  let gateway: ReturnType<typeof request>;
  let calls: ForwardedCall[] = [];
  let reservasDown = false;
  let ownerId: string;

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      let input = '';
      req.setEncoding('utf8').on('data', (chunk: string) => {
        input += chunk;
      });
      req.on('end', () => {
        const url = req.url!;
        calls.push({
          url,
          headers: req.headers,
          body: input ? (JSON.parse(input) as unknown) : undefined,
        });
        if (reservasDown) return req.socket.destroy();
        res.setHeader('Content-Type', 'application/json');
        const [, , id, action] = url.split('/');
        if (action === 'pay')
          return res
            .writeHead(202)
            .end(JSON.stringify(reservation(id, 'PAYMENT_PENDING')));
        // Solo el dueño ve sus reservas, como en `reservas`.
        if (req.headers[INTERNAL_USER_HEADER] !== ownerId)
          return res
            .writeHead(404)
            .end(JSON.stringify(apiError('reservation_not_found')));
        if (id === confirmedId)
          return res.writeHead(409).end(
            JSON.stringify({
              error: {
                ...apiError('reservation_not_expirable').error,
                status: 'CONFIRMED',
              },
            }),
          );
        res.writeHead(200).end(JSON.stringify(reservation(id, 'EXPIRED')));
      });
    });
    const server = upstream;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('gateway_db')
      .start();
    redis = await new RedisContainer('redis:7-alpine').start();
    client = new Redis(redis.getConnectionUrl());
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        EVENTOS_URL: url,
        RESERVAS_URL: url,
        ENTRADAS_AVISOS_URL: url,
        JWT_SECRET: 'clave-exclusiva-de-pruebas-de-las-rutas-demo',
        LOG_LEVEL: 'silent',
        RATE_LIMIT_GUEST: '1000/600',
        // Ventana larga para que el conteo no cruce de ventana a mitad de prueba.
        RATE_LIMIT_DEMO: '10/600',
      }),
    );
    await migrateDatabase(app.get(GatewayDatabase));
    await app.init();
    gateway = request(app.getHttpServer());
  }, 180_000);

  beforeEach(async () => {
    calls = [];
    reservasDown = false;
    if (redis) await client?.flushdb();
  });

  afterAll(async () => {
    try {
      client?.disconnect();
      await app?.close();
      if (upstream?.listening) {
        const server = upstream;
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      }
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  }, 60_000);

  async function guest(): Promise<Buyer> {
    const response = await gateway.post('/auth/guest').expect(201);
    return {
      id: MeSchema.parse(response.body).user.id,
      cookie: (response.headers['set-cookie'] as unknown as string[])[0].split(
        ';',
      )[0],
    };
  }

  const setFault = (buyer: Buyer, body: object) =>
    gateway.post('/demo/faults').set('Cookie', buyer.cookie).send(body);
  const expire = (buyer: Buyer, id: string = reservationId) =>
    gateway.post(`/demo/reservations/${id}/expire`).set('Cookie', buyer.cookie);
  const pay = (buyer: Buyer) =>
    gateway
      .post(`/reservations/${reservationId}/pay`)
      .set('Cookie', buyer.cookie)
      .set(IDEMPOTENCY_KEY_HEADER, randomUUID());

  it('exige sesión en las tres rutas', async () => {
    const missing = apiError('unauthorized');
    await gateway
      .post('/demo/faults')
      .send({ mode: 'fail' })
      .expect(401, missing);
    await gateway
      .post(`/demo/reservations/${reservationId}/expire`)
      .expect(401, missing);
    await gateway.get('/demo/stream').expect(401, missing);
    expect(calls).toEqual([]);
    expect(await client!.keys('demo:*')).toEqual([]);
  });

  it('guarda la falla solo para quien la activa y la apaga con none', async () => {
    const a = await guest();
    const b = await guest();
    const response = await setFault(a, { mode: 'fail' }).expect(200);
    expect(DemoFaultResponseSchema.parse(response.body)).toEqual({
      fault: { mode: 'fail', secondsLeft: 120 },
    });
    const ttl = await client!.ttl(`demo:fault:${a.id}`);
    expect(ttl).toBeGreaterThan(110);
    expect(ttl).toBeLessThanOrEqual(120);

    await pay(b).expect(202);
    expect(calls.at(-1)?.body).toEqual({ demoFault: 'none' });
    await pay(a).expect(202);
    expect(calls.at(-1)?.body).toEqual({ demoFault: 'fail' });

    await setFault(a, { mode: 'none' }).expect(200, {
      fault: { mode: 'none', secondsLeft: 0 },
    });
    expect(await client!.exists(`demo:fault:${a.id}`)).toBe(0);
  });

  it('ignora un userId ajeno en el cuerpo y en la cabecera interna', async () => {
    const a = await guest();
    const b = await guest();
    await setFault(a, { mode: 'slow', userId: b.id })
      .set(INTERNAL_USER_HEADER, b.id)
      .expect(200);
    expect(await client!.keys('demo:fault:*')).toEqual([`demo:fault:${a.id}`]);
  });

  it.each([{}, { mode: 'otra' }, { mode: 1 }])(
    'rechaza el cuerpo %j con 400',
    async (body) => {
      const buyer = await guest();
      await setFault(buyer, body).expect(400, apiError('invalid_request'));
      expect(await client!.keys('demo:fault:*')).toEqual([]);
    },
  );

  it('vence la reserva propia pasando a reservas el usuario de la sesión', async () => {
    const owner = await guest();
    ownerId = owner.id;
    await expire(owner)
      .set(INTERNAL_USER_HEADER, randomUUID())
      .send({ userId: randomUUID() })
      .expect(200)
      .expect((response) => {
        expect(response.body.reservation).toMatchObject({
          id: reservationId,
          status: 'EXPIRED',
        });
      });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`/reservations/${reservationId}/expire`);
    expect(calls[0].headers[INTERNAL_USER_HEADER]).toBe(owner.id);
  });

  it('responde 404 al vencer la reserva de otro, aunque mande su cabecera', async () => {
    const owner = await guest();
    const intruder = await guest();
    ownerId = owner.id;
    await expire(intruder)
      .set(INTERNAL_USER_HEADER, owner.id)
      .expect(404, apiError('reservation_not_found'));
    expect(calls[0].headers[INTERNAL_USER_HEADER]).toBe(intruder.id);
  });

  it('pasa el 409 de reservas con su código y su estado', async () => {
    const owner = await guest();
    ownerId = owner.id;
    await expire(owner, confirmedId).expect(409, {
      error: {
        ...apiError('reservation_not_expirable').error,
        status: 'CONFIRMED',
      },
    });
  });

  it('rechaza un id que no es UUID sin llamar a reservas', async () => {
    const buyer = await guest();
    await expire(buyer, 'no-es-uuid').expect(400, apiError('invalid_request'));
    expect(calls).toEqual([]);
  });

  it('responde 503 reservations_unavailable con reservas caído', async () => {
    const buyer = await guest();
    reservasDown = true;
    await expire(buyer).expect(503, apiError('reservations_unavailable'));
  });

  it('comparte el cupo demo entre las dos rutas y no gasta el de write', async () => {
    const buyer = await guest();
    ownerId = buyer.id;
    for (let i = 0; i < 5; i++) {
      await setFault(buyer, { mode: 'fail' }).expect(200);
      await expire(buyer).expect(200);
    }
    const limited = await setFault(buyer, { mode: 'fail' }).expect(429);
    expect(Number(limited.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(limited.body.error.code).toBe('rate_limited');
    await expire(buyer).expect(429);
    expect(await client!.keys(`rl:write:u:${buyer.id}:*`)).toEqual([]);
    expect(await client!.keys(`rl:demo:u:${buyer.id}:*`)).toHaveLength(1);
    await pay(buyer).expect(202);
  });

  it('responde 503 demo_unavailable con Redis detenido', async () => {
    const buyer = await guest();
    client?.disconnect();
    await redis?.stop();
    redis = undefined;
    for (const mode of ['fail', 'none']) {
      await setFault(buyer, { mode }).expect(503, apiError('demo_unavailable'));
    }
  }, 30_000);
});
