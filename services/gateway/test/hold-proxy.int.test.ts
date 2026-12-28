import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import {
  CORRELATION_HEADER,
  ERROR_CODES,
  INTERNAL_USER_HEADER,
  SESSION_COOKIE,
  isCorrelationId,
  type InternalCreateHoldRequest,
} from '@ticketera/contracts';
import request from 'supertest';
import { UsersRepository } from '../src/auth/users.repository';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';
import { RateLimiter } from '../src/rate-limit/rate-limiter';

const buyer = {
  id: randomUUID(),
  name: 'Invitado Demo',
  type: 'guest' as const,
  email: 'guest@demo.local',
};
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
const hold = { eventId: event.id, seatIds: ['A1'] };
const reservation = {
  reservation: {
    id: randomUUID(),
    eventId: event.id,
    status: 'HELD',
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
const secret = 'clave-exclusiva-de-pruebas-del-proxy';
const token = new JwtService({ secret }).sign(
  { sub: buyer.id, type: buyer.type },
  { expiresIn: 3600 },
);
const cookie = `${SESSION_COOKIE}=${token}`;

function apiError(code: keyof typeof ERROR_CODES) {
  return { error: { code, message: ERROR_CODES[code].message } };
}

describe('proxy de reservas', () => {
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;
  let headers: IncomingHttpHeaders | undefined;
  let forwardedBody: unknown;
  let forwardedCalls: Array<{
    method: string | undefined;
    url: string | undefined;
  }>;

  async function startGateway(
    status = 201,
    body: unknown = reservation,
    delayMs = 0,
  ) {
    forwardedCalls = [];
    upstream = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === `/events/${event.id}`)
        return res.end(JSON.stringify(detail));
      if (req.url?.startsWith('/events/')) return res.writeHead(404).end();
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
    const server = upstream;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    app = await createApp(
      readConfig({
        DATABASE_URL: 'postgres://gateway:demo@127.0.0.1:5432/gateway_db',
        REDIS_URL: 'redis://127.0.0.1:6379',
        JWT_SECRET: secret,
        EVENTOS_URL: url,
        RESERVAS_URL: url,
        ENTRADAS_AVISOS_URL: url,
        LOG_LEVEL: 'silent',
      }),
    );
    jest.spyOn(app.get(RateLimiter), 'retryAfter').mockResolvedValue(undefined);
    jest.spyOn(app.get(UsersRepository), 'findById').mockResolvedValue(buyer);
    await app.init();
    return request(app.getHttpServer());
  }

  afterEach(async () => {
    await app?.close();
    if (!upstream) return;
    const server = upstream;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  });

  it('exige sesión en todas las rutas de reservas', async () => {
    const gateway = await startGateway();
    const missing = apiError('unauthorized');
    const path = `/reservations/${reservation.reservation.id}`;
    await gateway.post('/reservations').send(hold).expect(401, missing);
    await gateway
      .get(`/reservations/active?eventId=${event.id}`)
      .expect(401, missing);
    await gateway.get(path).expect(401, missing);
    await gateway.delete(path).expect(401, missing);
    expect(forwardedCalls).toEqual([]);
  });

  it.each([
    [{ ...hold, seatIds: [] }, 'invalid_request'],
    [
      { ...hold, seatIds: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'] },
      'invalid_request',
    ],
    [{ ...hold, seatIds: ['A1', 'A1'] }, 'invalid_request'],
    [{ seatIds: ['A1'] }, 'invalid_request'],
    [{ ...hold, seatIds: ['Z99'] }, 'invalid_seats'],
    [{ ...hold, eventId: randomUUID() }, 'event_not_found'],
  ] as const)(
    'valida %j antes de pedir la retención',
    async (payload, code) => {
      const gateway = await startGateway();
      await gateway
        .post('/reservations')
        .set('Cookie', cookie)
        .send(payload)
        .expect(ERROR_CODES[code].status, apiError(code));
      expect(forwardedCalls).toEqual([]);
    },
  );

  it('copia el comprador y el evento y usa las cabeceras generadas por gateway', async () => {
    const gateway = await startGateway();
    const clientCorrelationId = randomUUID();
    const response = await gateway
      .post('/reservations')
      .set('Cookie', cookie)
      .set(INTERNAL_USER_HEADER, randomUUID())
      .set('X-Forwarded-For', '192.0.2.5')
      .set(CORRELATION_HEADER, clientCorrelationId)
      .send({
        ...hold,
        buyer: { name: 'Otro comprador' },
        event: { priceClp: 1 },
        clientKey: 'f'.repeat(64),
      })
      .expect(201, reservation);
    const expected: InternalCreateHoldRequest = {
      ...hold,
      buyer: { name: buyer.name, email: buyer.email, type: buyer.type },
      event: {
        name: event.name,
        startsAt: event.startsAt,
        priceClp: event.priceClp,
      },
      clientKey: expect.stringMatching(/^[0-9a-f]{64}$/),
    };
    expect(forwardedBody).toEqual(expected);
    expect(forwardedBody).not.toMatchObject({ clientKey: 'f'.repeat(64) });
    expect(headers?.[INTERNAL_USER_HEADER]).toBe(buyer.id);
    expect(headers?.[CORRELATION_HEADER]).toBe(
      response.get(CORRELATION_HEADER),
    );
    expect(isCorrelationId(headers?.[CORRELATION_HEADER])).toBe(true);
    expect(headers?.[CORRELATION_HEADER]).not.toBe(clientCorrelationId);
    expect(headers).not.toHaveProperty('x-forwarded-for');
    expect(headers).not.toHaveProperty('cookie');
  });

  it.each([
    { error: { ...apiError('seats_unavailable').error, seats: ['A1'] } },
    {
      error: {
        ...apiError('active_hold_exists').error,
        reservationId: reservation.reservation.id,
      },
    },
  ])('conserva el conflicto de reservas %j', async (conflict) => {
    const gateway = await startGateway(409, conflict);
    await gateway
      .post('/reservations')
      .set('Cookie', cookie)
      .send(hold)
      .expect(409, conflict);
  });

  it('responde en menos de 3,3 s si reservas tarda 3,5 s', async () => {
    const gateway = await startGateway(201, reservation, 3500);
    await gateway
      .post('/reservations')
      .set('Cookie', cookie)
      .send(hold)
      .timeout({ deadline: 3300 })
      .expect(503, apiError('reservations_unavailable'));
  });

  it.each([201, 409, 500])(
    'responde 503 ante un contrato inválido o un fallo http %s',
    async (status) => {
      const gateway = await startGateway(status, {});
      await gateway
        .post('/reservations')
        .set('Cookie', cookie)
        .send(hold)
        .expect(503, apiError('reservations_unavailable'));
    },
  );

  it('retoma únicamente los asientos devueltos para el evento solicitado', async () => {
    const gateway = await startGateway(200);
    const path = `/reservations/active?eventId=${event.id}`;
    await gateway.get(path).set('Cookie', cookie).expect(200, reservation);
    expect(forwardedCalls).toEqual([{ method: 'GET', url: path }]);
    expect(headers?.[INTERNAL_USER_HEADER]).toBe(buyer.id);
  });

  it('conserva el 404 de reservas al consultar, retomar o soltar', async () => {
    const missing = apiError('reservation_not_found');
    const gateway = await startGateway(404, missing);
    const path = `/reservations/${reservation.reservation.id}`;
    const active = `/reservations/active?eventId=${event.id}`;
    await gateway.get(path).set('Cookie', cookie).expect(404, missing);
    await gateway.get(active).set('Cookie', cookie).expect(404, missing);
    await gateway.delete(path).set('Cookie', cookie).expect(404, missing);
    expect(forwardedCalls).toEqual([
      { method: 'GET', url: path },
      { method: 'GET', url: active },
      { method: 'DELETE', url: path },
    ]);
  });

  it('soltar devuelve 204 sin cuerpo', async () => {
    const gateway = await startGateway(204);
    const path = `/reservations/${reservation.reservation.id}`;
    const response = await gateway
      .delete(path)
      .set('Cookie', cookie)
      .expect(204);
    expect(response.text).toBe('');
    expect(forwardedCalls).toEqual([{ method: 'DELETE', url: path }]);
  });
});
