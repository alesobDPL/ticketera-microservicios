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
  MESSAGE_TYPES,
  ReservationCancelledSchema,
  ReservationResponseSchema,
} from '@ticketera/contracts';
import request from 'supertest';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';

describe('Soltar una retención', () => {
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

  async function hold(
    userId: string,
    seatIds: string[],
    correlationId = randomUUID(),
  ) {
    const { body } = await server
      .post('/reservations')
      .set(INTERNAL_USER_HEADER, userId)
      .set(CORRELATION_HEADER, correlationId)
      .send({
        eventId: galaId,
        seatIds,
        buyer: { type: 'guest', name: 'Invitado', email: 'guest@demo.local' },
        event: {
          name: 'Gala de Verano',
          startsAt: '2028-01-22T23:00:00Z',
          priceClp: 18000,
        },
      })
      .expect(201);
    return ReservationResponseSchema.parse(body).reservation.id;
  }

  it('cancela la reserva y libera sus asientos una sola vez', async () => {
    const userId = randomUUID();
    const correlationId = randomUUID();
    const id = await hold(userId, ['A1', 'A2'], correlationId);
    const path = `/reservations/${id}`;
    const response = await server
      .delete(path)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(204);
    expect(response.text).toBe('');
    expect(
      await db
        .selectFrom('reservations')
        .select(['status', 'status_reason'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: 'CANCELLED', status_reason: 'released' });
    const { body } = await server
      .get(path)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(200);
    expect(body.reservation).toMatchObject({
      status: 'CANCELLED',
      statusReason: 'released',
      paymentRejectionReason: null,
      confirmedAt: null,
      secondsLeft: 0,
    });
    expect(
      await db
        .selectFrom('event_seats')
        .select(['status', 'reservation_id'])
        .where('event_id', '=', galaId)
        .where('seat_id', 'in', ['A1', 'A2'])
        .execute(),
    ).toEqual([
      { status: 'available', reservation_id: null },
      { status: 'available', reservation_id: null },
    ]);

    const nextId = await hold(randomUUID(), ['A1']);
    await server
      .delete(path)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(409, {
        error: {
          code: 'reservation_not_held',
          message: ERROR_CODES.reservation_not_held.message,
          status: 'CANCELLED',
        },
      });
    expect(
      await db
        .selectFrom('event_seats')
        .select(['status', 'reservation_id'])
        .where('event_id', '=', galaId)
        .where('seat_id', '=', 'A1')
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: 'held', reservation_id: nextId });
    const messages = await db.selectFrom('outbox').selectAll().execute();
    expect(messages).toHaveLength(1);
    const [message] = messages;
    expect(message.type).toBe(MESSAGE_TYPES.RESERVATION_CANCELLED);
    expect(message.routing_key).toBe(MESSAGE_TYPES.RESERVATION_CANCELLED);
    expect(ReservationCancelledSchema.parse(message.payload)).toMatchObject({
      messageId: message.id,
      correlationId,
      causationId: correlationId,
      payload: { reservationId: id, eventId: galaId, reason: 'released' },
    });
  });

  it('oculta la retención al intentar soltarla otro usuario', async () => {
    const id = await hold(randomUUID(), ['A3']);
    await server
      .delete(`/reservations/${id}`)
      .set(INTERNAL_USER_HEADER, randomUUID())
      .expect(404, {
        error: {
          code: 'reservation_not_found',
          message: ERROR_CODES.reservation_not_found.message,
        },
      });
    expect(
      await db
        .selectFrom('reservations')
        .select('status')
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: 'HELD' });
  });
});
