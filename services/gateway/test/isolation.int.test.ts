import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import {
  CatalogSeedSchema,
  ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_EMAIL_HEADER,
  INTERNAL_USER_HEADER,
  MeSchema,
  ReservationResponseSchema,
  venueSeats,
  type Ticket,
} from '@ticketera/contracts';
import { Client } from 'pg';
import request from 'supertest';
import { readConfig as readReservasConfig } from '../../reservas/src/config';
import { createApp as createReservasApp } from '../../reservas/src/main';
import { readConfig } from '../src/config';
import { GatewayDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';
import { createApp } from '../src/main';

describe('aislamiento de reservas entre invitados', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let eventos: ReturnType<typeof createServer> | undefined;
  let entradas: ReturnType<typeof createServer> | undefined;
  let reservas: Awaited<ReturnType<typeof createReservasApp>> | undefined;
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let eventId: string;
  let seatId: string;
  let ownerEmail: string;
  let ticket: Ticket;

  beforeAll(async () => {
    const seedFile = resolve(__dirname, '../../../infra/seed/catalog.json');
    const { events, venues } = CatalogSeedSchema.parse(
      JSON.parse(await readFile(seedFile, 'utf8')),
    );
    const event = events.find((candidate) => !candidate.seededSoldOut)!;
    const venue = venues.find(({ id }) => id === event.venueId)!;
    const seats = venueSeats(venue);
    eventId = event.id;
    seatId = seats[0].seatId;
    eventos = createServer((req, res) => {
      if (req.url !== `/events/${eventId}`) return res.writeHead(404).end();
      const { id, name, startsAt, priceClp, featured } = event;
      const { rows, seatsPerRow, aisleAfter } = venue;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          event: {
            id,
            name,
            startsAt,
            priceClp,
            featured,
            venue: { id: venue.id, name: venue.name, city: venue.city },
          },
          layout: { rows, seatsPerRow, aisleAfter },
          seats,
        }),
      );
    });
    const server = eventos;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    entradas = createServer((req, res) => {
      const ownsTicket = req.headers[INTERNAL_USER_EMAIL_HEADER] === ownerEmail;
      const path = new URL(req.url!, 'http://localhost').pathname;
      res.setHeader('Content-Type', 'application/json');
      if (path === '/tickets')
        return res.end(JSON.stringify({ tickets: ownsTicket ? [ticket] : [] }));
      const isEmail = path === `/reservations/${ticket.reservationId}/email`;
      if (!ownsTicket) {
        const code = isEmail ? 'reservation_not_found' : 'ticket_not_found';
        return res.writeHead(404).end(
          JSON.stringify({
            error: { code, message: ERROR_CODES[code].message },
          }),
        );
      }
      if (isEmail)
        return res.end(
          JSON.stringify({
            email: {
              reservationId: ticket.reservationId,
              to: ownerEmail,
              subject: 'Tus entradas',
              text: 'Te enviamos tus entradas.',
              status: 'PENDING',
              sentAt: null,
            },
          }),
        );
      if (path === `/tickets/${ticket.id}/verify`)
        return res.end(
          JSON.stringify({ result: 'valid', usedAt: ticket.issuedAt }),
        );
      return res.end(JSON.stringify({ ticket }));
    });
    const entradasServer = entradas;
    await new Promise<void>((resolve, reject) => {
      entradasServer.once('error', reject);
      entradasServer.listen(0, '127.0.0.1', resolve);
    });

    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('gateway_db')
      .start();
    redis = await new RedisContainer('redis:7-alpine').start();
    const databaseUrl = postgres.getConnectionUri();
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query('CREATE DATABASE reservas_db');
    } finally {
      await client.end();
    }
    const reservasDatabaseUrl = new URL(databaseUrl);
    reservasDatabaseUrl.pathname = '/reservas_db';
    const redisUrl = redis.getConnectionUrl();
    reservas = await createReservasApp(
      readReservasConfig({
        DATABASE_URL: reservasDatabaseUrl.toString(),
        REDIS_URL: redisUrl,
        SEED_FILE: seedFile,
        SWEEP_ENABLED: 'false',
        LOG_LEVEL: 'silent',
      }),
    );
    await reservas.listen(0, '127.0.0.1');
    app = await createApp(
      readConfig({
        DATABASE_URL: databaseUrl,
        REDIS_URL: redisUrl,
        JWT_SECRET: 'clave-exclusiva-de-pruebas-de-aislamiento',
        EVENTOS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        RESERVAS_URL: await reservas.getUrl(),
        ENTRADAS_AVISOS_URL: `http://127.0.0.1:${(entradasServer.address() as AddressInfo).port}`,
        LOG_LEVEL: 'silent',
      }),
    );
    await migrateDatabase(app.get(GatewayDatabase));
    await app.init();
  }, 120_000);

  afterAll(async () => {
    try {
      await Promise.all([app?.close(), reservas?.close()]);
    } finally {
      await Promise.all([
        redis?.stop(),
        postgres?.stop(),
        new Promise<void>((resolve) => {
          if (!eventos) return resolve();
          eventos.close(() => resolve());
          eventos.closeAllConnections();
        }),
        new Promise<void>((resolve) => {
          if (!entradas) return resolve();
          entradas.close(() => resolve());
          entradas.closeAllConnections();
        }),
      ]);
    }
  }, 30_000);

  it('devuelve el mismo 404 al ver, pagar, soltar o retomar la reserva ajena', async () => {
    const owner = request.agent(app!.getHttpServer());
    const other = request.agent(app!.getHttpServer());
    const guest = await owner.post('/auth/guest').expect(201);
    const ownerId = MeSchema.parse(guest.body).user.id;
    await other.post('/auth/guest').expect(201);
    const created = await owner
      .post('/reservations')
      .send({ eventId, seatIds: [seatId] })
      .expect(201);
    const { reservation } = ReservationResponseSchema.parse(created.body);
    const path = `/reservations/${reservation.id}`;
    const active = `/reservations/active?eventId=${eventId}`;
    const missing = {
      error: {
        code: 'reservation_not_found',
        message: ERROR_CODES.reservation_not_found.message,
      },
    };
    await other
      .get(path)
      .set(INTERNAL_USER_HEADER, ownerId)
      .expect(404, missing);
    await other
      .post(`${path}/pay`)
      .set(INTERNAL_USER_HEADER, ownerId)
      .set(IDEMPOTENCY_KEY_HEADER, randomUUID())
      .expect(404, missing);
    await other
      .delete(path)
      .set(INTERNAL_USER_HEADER, ownerId)
      .expect(404, missing);
    await other
      .get(active)
      .set(INTERNAL_USER_HEADER, ownerId)
      .expect(404, missing);
    for (const guest of [owner, other]) {
      const map = await guest.get(`/events/${eventId}/seats`).expect(200);
      expect(map.body).toMatchObject({
        seats: expect.arrayContaining([
          expect.objectContaining({ seatId, status: 'held' }),
        ]),
      });
    }
    const ownActive = await owner.get(active).expect(200);
    expect(ReservationResponseSchema.parse(ownActive.body).reservation.id).toBe(
      reservation.id,
    );
    await owner.get(path).expect(200);
    await owner.delete(path).expect(204);
  });

  it('aísla las entradas y el correo de cada invitado', async () => {
    const owner = request.agent(app!.getHttpServer());
    const other = request.agent(app!.getHttpServer());
    const anonymous = request(app!.getHttpServer());
    const guest = await owner.post('/auth/guest').expect(201);
    const ownerId = MeSchema.parse(guest.body).user.id;
    ownerEmail = `guest-${ownerId}@demo.local`;
    await other.post('/auth/guest').expect(201);
    const id = randomUUID();
    ticket = {
      id,
      reservationId: randomUUID(),
      event: {
        id: eventId,
        name: 'Concierto',
        startsAt: '2028-01-01T20:00:00-03:00',
      },
      seat: { seatId, label: seatId },
      code: `TK-${id.slice(0, 8).toUpperCase()}`,
      qrPayload: `TKT1.${id}.${'A'.repeat(43)}`,
      qrImage: 'data:image/png;base64,AAAA',
      issuedAt: '2028-01-01T19:00:00-03:00',
      usedAt: null,
      demoExpired: false,
    };
    const verifyBody = { qrPayload: ticket.qrPayload };
    const routes = [
      ['get', `/tickets?reservationId=${ticket.reservationId}`],
      ['get', `/tickets/${ticket.id}`],
      ['post', `/tickets/${ticket.id}/verify`],
      ['get', `/reservations/${ticket.reservationId}/email`],
    ] as const;
    for (const [method, path] of routes) {
      const anonymousCall = anonymous[method](path);
      const ownerCall = owner[method](path);
      const otherCall = other[method](path)
        .set(INTERNAL_USER_HEADER, ownerId)
        .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail);
      if (method === 'post') {
        anonymousCall.send(verifyBody);
        ownerCall.send(verifyBody);
        otherCall.send(verifyBody);
      }
      await anonymousCall.expect(401, {
        error: {
          code: 'unauthorized',
          message: ERROR_CODES.unauthorized.message,
        },
      });
      await ownerCall.expect(200);
      if (path.startsWith('/tickets?')) {
        await otherCall.expect(200, { tickets: [] });
      } else {
        const code = path.endsWith('/email')
          ? 'reservation_not_found'
          : 'ticket_not_found';
        await otherCall.expect(404, {
          error: { code, message: ERROR_CODES[code].message },
        });
      }
    }
    await owner.get('/tickets').expect(200, { tickets: [ticket] });
    await other.get('/tickets').expect(200, { tickets: [] });
  });
});
