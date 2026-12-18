import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import {
  CORRELATION_HEADER,
  ERROR_CODES,
  INTERNAL_USER_HEADER,
  ReservationResponseSchema,
} from '@ticketera/contracts';
import { sql } from 'kysely';
import request from 'supertest';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const jazzId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a14';
const buyer = { type: 'guest', name: 'Invitado', email: 'guest@demo.local' };
const event = {
  name: 'Gala de Verano',
  startsAt: '2028-01-22T20:00:00-03:00',
  priceClp: 18000,
};

describe('Retener y retomar', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;
  let db: ReservasDatabase;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'false',
        LOG_LEVEL: 'silent',
      }),
    );
    await app.init();
    server = request(app.getHttpServer());
    db = app.get(ReservasDatabase);
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  });

  function hold(userId: string, seatIds: string[], eventId = galaId) {
    return server
      .post('/reservations')
      .set(INTERNAL_USER_HEADER, userId)
      .send({ eventId, seatIds, buyer, event });
  }

  function active(userId: string) {
    return server
      .get('/reservations/active')
      .query({ eventId: galaId })
      .set(INTERNAL_USER_HEADER, userId);
  }

  it('crea la retención con etiquetas, total, tiempo y copias de evento y comprador', async () => {
    const userId = randomUUID();
    const correlationId = randomUUID();
    const { body } = await hold(userId, ['A3', 'A4'])
      .set(CORRELATION_HEADER, correlationId)
      .expect(201);
    const { reservation } = ReservationResponseSchema.parse(body);
    expect(body.reservation).toMatchObject({
      statusReason: null,
      paymentRejectionReason: null,
      confirmedAt: null,
    });
    expect(reservation).toMatchObject({
      eventId: galaId,
      status: 'HELD',
      seats: [
        { seatId: 'A3', label: 'A3' },
        { seatId: 'A4', label: 'A4' },
      ],
      totalClp: 36000,
    });
    expect(reservation.secondsLeft).toBeGreaterThanOrEqual(595);
    expect(reservation.secondsLeft).toBeLessThanOrEqual(600);
    expect(
      await db
        .selectFrom('reservations')
        .selectAll()
        .where('id', '=', reservation.id)
        .executeTakeFirstOrThrow(),
    ).toMatchObject({
      user_id: userId,
      buyer_type: buyer.type,
      buyer_name: buyer.name,
      buyer_email: buyer.email,
      event_name: event.name,
      event_starts_at: new Date(event.startsAt),
      price_clp: event.priceClp,
      correlation_id: correlationId,
    });
  });

  it.each([
    { seats: ['inexistente'], code: 'invalid_seats' },
    { seats: ['A5', 'A5'], code: 'invalid_seats' },
    {
      seats: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'],
      code: 'invalid_request',
    },
  ] as const)('rechaza $seats con $code', async ({ seats, code }) => {
    await hold(randomUUID(), [...seats]).expect(400, {
      error: { code, message: ERROR_CODES[code].message },
    });
  });

  it('identifica el asiento vendido', async () => {
    await hold(randomUUID(), ['A1'], jazzId).expect(409, {
      error: {
        code: 'seats_unavailable',
        message: ERROR_CODES.seats_unavailable.message,
        seats: ['A1'],
      },
    });
  });

  it('requiere una cabecera interna con un UUID para las reservas', async () => {
    const error = {
      error: {
        code: 'unauthorized',
        message: ERROR_CODES.unauthorized.message,
      },
    };
    await server
      .post('/reservations')
      .send({ eventId: galaId, seatIds: ['A1'], buyer, event })
      .expect(401, error);
    await active('inválido').expect(401, error);
    await server.get(`/reservations/${randomUUID()}`).expect(401, error);
    await server.delete(`/reservations/${randomUUID()}`).expect(401, error);
  });

  it('devuelve el id del conflicto y permite retomar solo al dueño', async () => {
    const userId = randomUUID();
    const otherId = randomUUID();
    const { body } = await hold(userId, ['B3']).expect(201);
    const { reservation } = ReservationResponseSchema.parse(body);
    await hold(userId, ['B4']).expect(409, {
      error: {
        code: 'active_hold_exists',
        message: ERROR_CODES.active_hold_exists.message,
        reservationId: reservation.id,
      },
    });

    const path = `/reservations/${reservation.id}`;
    const resumed = await active(userId).expect(200);
    const found = await server
      .get(path)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(200);
    for (const response of [resumed, found]) {
      expect(response.body.reservation).toMatchObject({
        statusReason: null,
        paymentRejectionReason: null,
        confirmedAt: null,
      });
      expect(
        ReservationResponseSchema.parse(response.body).reservation,
      ).toMatchObject({
        id: reservation.id,
        seats: reservation.seats,
        status: 'HELD',
      });
    }
    const notFound = {
      error: {
        code: 'reservation_not_found',
        message: ERROR_CODES.reservation_not_found.message,
      },
    };
    await active(otherId).expect(404, notFound);
    await server
      .get(path)
      .set(INTERNAL_USER_HEADER, otherId)
      .expect(404, notFound);
    await server
      .delete(path)
      .set(INTERNAL_USER_HEADER, otherId)
      .expect(404, notFound);
    await active(userId).expect(200);
  });

  it('omite la retención vencida al retomar, pero aún permite soltarla', async () => {
    const userId = randomUUID();
    const { body } = await hold(userId, ['C1', 'C2']).expect(201);
    const { reservation } = ReservationResponseSchema.parse(body);
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', reservation.id)
      .execute();

    await active(userId).expect(404, {
      error: {
        code: 'reservation_not_found',
        message: ERROR_CODES.reservation_not_found.message,
      },
    });
    await hold(userId, ['C5']).expect(409, {
      error: {
        code: 'active_hold_exists',
        message: ERROR_CODES.active_hold_exists.message,
        reservationId: reservation.id,
      },
    });
    await server
      .delete(`/reservations/${reservation.id}`)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(204);
    expect(
      await db
        .selectFrom('event_seats')
        .select(['seat_id', 'status', 'reservation_id'])
        .where('event_id', '=', galaId)
        .where('seat_id', 'in', ['C1', 'C2'])
        .orderBy('seat_id')
        .execute(),
    ).toEqual([
      { seat_id: 'C1', status: 'available', reservation_id: null },
      { seat_id: 'C2', status: 'available', reservation_id: null },
    ]);
  });
});
