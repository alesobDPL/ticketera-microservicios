import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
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
  ERROR_CODES,
  INTERNAL_USER_HEADER,
  ReservationResponseSchema,
} from '@ticketera/contracts';
import request from 'supertest';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';

describe('Concurrencia de retenciones', () => {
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
    await app.listen(0, '127.0.0.1');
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

  afterEach(async () => {
    if (!db) return;
    const activeSeats = await db
      .selectFrom('reservation_seats as rs')
      .innerJoin('reservations as r', 'r.id', 'rs.reservation_id')
      .select(['rs.event_id', 'rs.seat_id', 'rs.reservation_id'])
      .where('r.status', 'in', ['HELD', 'PAYMENT_PENDING'])
      .orderBy(['rs.event_id', 'rs.seat_id'])
      .execute();
    const heldSeats = await db
      .selectFrom('event_seats')
      .select(['event_id', 'seat_id', 'reservation_id'])
      .where('status', '=', 'held')
      .orderBy(['event_id', 'seat_id'])
      .execute();
    expect(heldSeats).toEqual(activeSeats);
  });

  function hold(userId: string, seatIds: string[]) {
    return server
      .post('/reservations')
      .set(INTERNAL_USER_HEADER, userId)
      .send({
        eventId: galaId,
        seatIds,
        buyer: { type: 'guest', name: 'Invitado', email: 'guest@demo.local' },
        event: {
          name: 'Gala de Verano',
          startsAt: '2028-01-22T23:00:00Z',
          priceClp: 18000,
        },
      });
  }

  it('solo concede F7 a uno de 20 usuarios', async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => hold(randomUUID(), ['F7'])),
    );
    const winners = responses.filter(({ status }) => status === 201);
    const losers = responses.filter(({ status }) => status === 409);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(19);
    for (const { body } of losers) {
      expect(body.error).toMatchObject({
        code: 'seats_unavailable',
        seats: ['F7'],
      });
    }
    const { reservation } = ReservationResponseSchema.parse(winners[0].body);
    expect(
      await db
        .selectFrom('reservation_seats as rs')
        .innerJoin('reservations as r', 'r.id', 'rs.reservation_id')
        .select('r.id')
        .where('r.status', '=', 'HELD')
        .where('rs.event_id', '=', galaId)
        .where('rs.seat_id', '=', 'F7')
        .execute(),
    ).toEqual([{ id: reservation.id }]);
  });

  it('bloquea los asientos cruzados en el mismo orden en diez pares', async () => {
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => [
        hold(randomUUID(), ['B1', 'B2']),
        hold(randomUUID(), ['B2', 'B1']),
      ]).flat(),
    );
    expect(responses.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(responses.filter(({ status }) => status === 409)).toHaveLength(19);
  });

  it('solo concede una retención al usuario que pide dos en paralelo', async () => {
    const userId = randomUUID();
    const responses = await Promise.all([
      hold(userId, ['D1']),
      hold(userId, ['D2']),
    ]);
    const [created, conflict] = responses.sort((a, b) => a.status - b.status);
    expect([created.status, conflict.status]).toEqual([201, 409]);
    const { reservation } = ReservationResponseSchema.parse(created.body);
    expect(conflict.body.error).toMatchObject({
      code: 'active_hold_exists',
      reservationId: reservation.id,
    });
    expect(
      await db
        .selectFrom('reservations')
        .select('id')
        .where('user_id', '=', userId)
        .where('event_id', '=', galaId)
        .where('status', '=', 'HELD')
        .execute(),
    ).toEqual([{ id: reservation.id }]);
    const losingSeat = reservation.seats[0].seatId === 'D1' ? 'D2' : 'D1';
    expect(
      await db
        .selectFrom('event_seats')
        .select(['status', 'reservation_id'])
        .where('event_id', '=', galaId)
        .where('seat_id', '=', losingSeat)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: 'available', reservation_id: null });
  });

  it('traduce lock_timeout y conserva libres todos los asientos del pedido', async () => {
    const userId = randomUUID();
    await db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('event_seats')
        .select('seat_id')
        .where('event_id', '=', galaId)
        .where('seat_id', '=', 'C3')
        .forUpdate()
        .executeTakeFirstOrThrow();
      await Promise.all([
        hold(userId, ['C3', 'C4']).expect(409, {
          error: {
            code: 'seats_unavailable',
            message: ERROR_CODES.seats_unavailable.message,
            seats: ['C3', 'C4'],
          },
        }),
        setTimeout(1500),
      ]);
    });
    expect(
      await db
        .selectFrom('event_seats')
        .select(['status', 'reservation_id'])
        .where('event_id', '=', galaId)
        .where('seat_id', 'in', ['C3', 'C4'])
        .execute(),
    ).toEqual([
      { status: 'available', reservation_id: null },
      { status: 'available', reservation_id: null },
    ]);
    expect(
      await db
        .selectFrom('reservations')
        .select('id')
        .where('user_id', '=', userId)
        .execute(),
    ).toEqual([]);
  });
});
