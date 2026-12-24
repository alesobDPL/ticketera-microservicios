import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import {
  EventDetailResponseSchema,
  SeatMapResponseSchema,
  SESSION_COOKIE,
  type CatalogEventDetail,
} from '@ticketera/contracts';
import { PinoLogger } from 'nestjs-pino';
import request from 'supertest';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';
import { RateLimiter } from '../src/rate-limit/rate-limiter';

const eventIds = Array.from({ length: 4 }, () => randomUUID());
const eventId = eventIds[0];
const detail: CatalogEventDetail = {
  event: {
    id: eventId,
    name: 'Concierto',
    startsAt: '2028-01-01T20:00:00-03:00',
    priceClp: 18000,
    featured: true,
    venue: { id: randomUUID(), name: 'Teatro Central', city: 'Santiago' },
  },
  layout: { rows: ['A'], seatsPerRow: 4, aisleAfter: 2 },
  seats: Array.from({ length: 4 }, (_, index) => ({
    seatId: `A${index + 1}`,
    row: 'A',
    number: index + 1,
    label: `A${index + 1}`,
  })),
};
const events = eventIds.map((id) => ({ ...detail.event, id }));
const secret = 'clave-exclusiva-de-pruebas-de-detalle';

describe('detalle y disponibilidad de eventos', () => {
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;

  async function startGateway(reservas: RequestListener) {
    upstream = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/events') return res.end(JSON.stringify({ events }));
      if (req.url === `/events/${eventId}`)
        return res.end(JSON.stringify(detail));
      if (req.url?.startsWith('/events/') && !req.url.endsWith('/seat-states'))
        return res.writeHead(404).end();
      reservas(req, res);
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
        RESERVAS_TIMEOUT_MS: '100',
        LOG_LEVEL: 'silent',
      }),
    );
    jest.spyOn(app.get(RateLimiter), 'retryAfter').mockResolvedValue(undefined);
    await app.init();
    return request(app.getHttpServer());
  }

  afterEach(async () => {
    jest.restoreAllMocks();
    await app?.close();
    if (!upstream) return;
    const server = upstream;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  });

  it('clasifica los conteos y deja en null los eventos sin conteo', async () => {
    const gateway = await startGateway((_req, res) =>
      res.end(
        JSON.stringify({
          events: [0, 16, 17].map((available, index) => ({
            eventId: eventIds[index],
            total: 112,
            available,
          })),
        }),
      ),
    );
    const response = await gateway.get('/events').expect(200);
    const chips = ['sold_out', 'few_left', 'available', null];
    expect(response.body).toEqual({
      events: events.map((event, index) => ({
        ...event,
        availability: chips[index],
      })),
    });
  });

  it.each(['caído', 'lento'])(
    'mantiene la lista con chips nulos si reservas está %s',
    async (condition) => {
      const gateway = await startGateway((req) => {
        if (condition === 'caído') req.socket.destroy();
      });
      await gateway
        .get('/events')
        .timeout(1000)
        .expect(200, {
          events: events.map((event) => ({ ...event, availability: null })),
        });
    },
  );

  it('combina el detalle y el plano sin exponer quién retuvo un asiento', async () => {
    const gateway = await startGateway((req, res) => {
      if (req.url === `/events/${eventId}/seat-states`) {
        res.end(
          JSON.stringify({
            eventId,
            seats: [
              { seatId: 'A1', status: 'available' },
              { seatId: 'A2', status: 'held', userId: randomUUID() },
              { seatId: 'A3', status: 'sold' },
            ],
          }),
        );
      } else {
        res.end(
          JSON.stringify({ events: [{ eventId, total: 4, available: 1 }] }),
        );
      }
    });
    const warn = jest.spyOn(PinoLogger.prototype, 'warn');
    const userId = randomUUID();
    const token = new JwtService({ secret }).sign(
      { sub: userId, type: 'guest' },
      { expiresIn: 60 },
    );
    const cookie = `${SESSION_COOKIE}=${token}`;
    const summary = await gateway
      .get(`/events/${eventId}`)
      .set('Cookie', cookie)
      .expect(200);
    expect(EventDetailResponseSchema.parse(summary.body)).toEqual({
      event: { ...detail.event, availability: 'available' },
    });
    const map = await gateway
      .get(`/events/${eventId}/seats`)
      .set('Cookie', cookie)
      .expect(200);
    const statuses = ['available', 'held', 'sold', 'sold'];
    expect(map.body).toEqual({
      eventId,
      layout: detail.layout,
      seats: detail.seats.map((seat, index) => ({
        ...seat,
        status: statuses[index],
      })),
    });
    SeatMapResponseSchema.parse(map.body);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ seatId: 'A4' }),
      expect.any(String),
    );
  });

  it('distingue un evento inexistente de un fallo de reservas', async () => {
    const gateway = await startGateway((_req, res) => res.writeHead(500).end());
    const missing = await gateway.get(`/events/${randomUUID()}`).expect(404);
    expect(missing.body).toMatchObject({ error: { code: 'event_not_found' } });
    const unavailable = await gateway
      .get(`/events/${eventId}/seats`)
      .expect(503);
    expect(unavailable.body).toMatchObject({
      error: { code: 'reservations_unavailable' },
    });
  });
});
