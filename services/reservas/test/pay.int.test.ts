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
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_HEADER,
  MESSAGE_TYPES,
  PAYMENTS_CHARGE_DEMO_ROUTING_KEY,
  PaymentsChargeSchema,
  ReservationResponseSchema,
} from '@ticketera/contracts';
import { sql } from 'kysely';
import request from 'supertest';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const paymentWindow = 90;

describe('Pagar y retomar', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;
  let db: ReservasDatabase;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PAYMENT_WINDOW_SECONDS: String(paymentWindow),
    });
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'false',
        LOG_LEVEL: 'silent',
        PAYMENT_WINDOW_SECONDS: String(paymentWindow),
      }),
    );
    await app.init();
    server = request(app.getHttpServer());
    db = app.get(ReservasDatabase);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  });

  async function hold(seatIds: string[]) {
    const userId = randomUUID();
    const correlationId = randomUUID();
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
    const { reservation } = ReservationResponseSchema.parse(body);
    return {
      userId,
      correlationId,
      reservation,
      id: reservation.id,
      key: randomUUID(),
    };
  }

  function pay(
    id: string,
    userId: string,
    key?: string,
    demoFault: 'none' | 'fail' | 'slow' = 'fail',
  ) {
    const operation = server
      .post(`/reservations/${id}/pay`)
      .set(INTERNAL_USER_HEADER, userId)
      .send({ demoFault, amount: 1 });
    if (key !== undefined) operation.set(IDEMPOTENCY_KEY_HEADER, key);
    return operation;
  }

  function get(id: string, userId: string) {
    return server.get(`/reservations/${id}`).set(INTERNAL_USER_HEADER, userId);
  }

  function active(userId: string) {
    return server
      .get('/reservations/active')
      .query({ eventId: galaId })
      .set(INTERNAL_USER_HEADER, userId);
  }

  function outbox(id: string) {
    return db
      .selectFrom('outbox')
      .selectAll()
      .where(sql<string>`payload->'payload'->>'reservationId'`, '=', id)
      .execute();
  }

  it('inicia un solo cobro con dos pedidos paralelos de la misma clave', async () => {
    const { id, userId, correlationId, reservation, key } = await hold([
      'A1',
      'A2',
    ]);
    const responses = await Promise.all([
      pay(id, userId, key).expect(202),
      pay(id, userId, key).expect(202),
    ]);
    for (const { body } of responses) {
      expect(body.reservation).toMatchObject({
        id,
        status: 'PAYMENT_PENDING',
        totalClp: reservation.totalClp,
        seats: reservation.seats,
        statusReason: null,
        paymentRejectionReason: null,
        confirmedAt: null,
      });
      const pending = ReservationResponseSchema.parse(body).reservation;
      expect(pending.secondsLeft).toBeGreaterThanOrEqual(paymentWindow - 5);
      expect(pending.secondsLeft).toBeLessThanOrEqual(paymentWindow);
      expect(pending.expiresAt).not.toBe(reservation.expiresAt);
    }
    expect(responses[0].body.reservation.expiresAt).toBe(
      responses[1].body.reservation.expiresAt,
    );
    const stored = await db
      .selectFrom('reservations')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(stored).toMatchObject({
      status: 'PAYMENT_PENDING',
      idempotency_key: key,
      expires_at: new Date(responses[0].body.reservation.expiresAt),
    });
    const messages = await outbox(id);
    expect(messages).toHaveLength(1);
    const [message] = messages;
    expect(message).toMatchObject({
      type: MESSAGE_TYPES.PAYMENTS_CHARGE,
      routing_key: PAYMENTS_CHARGE_DEMO_ROUTING_KEY,
    });
    expect(PaymentsChargeSchema.parse(message.payload)).toMatchObject({
      messageId: message.id,
      correlationId,
      causationId: correlationId,
      payload: {
        reservationId: id,
        userId,
        amount: stored.total_clp,
        demoFault: 'fail',
      },
    });
    expect(stored.total_clp).toBe(36000);
    expect(
      await db
        .selectFrom('event_seats')
        .select(['status', 'reservation_id'])
        .where('reservation_id', '=', id)
        .execute(),
    ).toEqual([
      { status: 'held', reservation_id: id },
      { status: 'held', reservation_id: id },
    ]);

    await pay(id, userId, randomUUID()).expect(409, {
      error: {
        code: 'payment_already_started',
        message: ERROR_CODES.payment_already_started.message,
        reservationId: id,
        status: 'PAYMENT_PENDING',
      },
    });
    for (const response of [
      await active(userId).expect(200),
      await get(id, userId).expect(200),
    ]) {
      expect(response.body.reservation).toMatchObject({
        id,
        status: 'PAYMENT_PENDING',
        statusReason: null,
        paymentRejectionReason: null,
        confirmedAt: null,
      });
    }
    await server
      .delete(`/reservations/${id}`)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(409, {
        error: {
          code: 'reservation_not_held',
          message: ERROR_CODES.reservation_not_held.message,
          status: 'PAYMENT_PENDING',
        },
      });
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', id)
      .execute();
    expect((await active(userId).expect(200)).body.reservation).toMatchObject({
      id,
      status: 'PAYMENT_PENDING',
      secondsLeft: 0,
    });
    expect(
      (await pay(id, userId, key).expect(202)).body.reservation,
    ).toMatchObject({ id, status: 'PAYMENT_PENDING', secondsLeft: 0 });
    expect(await outbox(id)).toEqual(messages);
  });

  it.each([
    ['fail', PAYMENTS_CHARGE_DEMO_ROUTING_KEY, 'B2'],
    ['slow', PAYMENTS_CHARGE_DEMO_ROUTING_KEY, 'B3'],
    ['none', MESSAGE_TYPES.PAYMENTS_CHARGE, 'B4'],
  ] as const)(
    'con demoFault %s publica con la clave %s sin cambiar el tipo',
    async (demoFault, routingKey, seat) => {
      const { id, userId, key } = await hold([seat]);
      await pay(id, userId, key, demoFault).expect(202);
      const messages = await outbox(id);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        type: MESSAGE_TYPES.PAYMENTS_CHARGE,
        routing_key: routingKey,
      });
      expect(PaymentsChargeSchema.parse(messages[0].payload)).toMatchObject({
        type: MESSAGE_TYPES.PAYMENTS_CHARGE,
        payload: { demoFault },
      });
    },
  );

  it('rechaza una retención vencida sin iniciar el cobro', async () => {
    const { id, userId, key } = await hold(['A3']);
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', id)
      .execute();
    await pay(id, userId, key).expect(409, {
      error: {
        code: 'reservation_expired',
        message: ERROR_CODES.reservation_expired.message,
        reservationId: id,
        status: 'HELD',
      },
    });
    expect(await outbox(id)).toEqual([]);
    expect((await get(id, userId).expect(200)).body.reservation).toMatchObject({
      status: 'HELD',
      secondsLeft: 0,
    });
  });

  it('valida la clave, el cuerpo y el dueño antes de pagar', async () => {
    const { id, userId, key } = await hold(['A4']);
    for (const invalidKey of [undefined, 'no-uuid']) {
      await pay(id, userId, invalidKey).expect(400, {
        error: {
          code: 'idempotency_key_required',
          message: ERROR_CODES.idempotency_key_required.message,
        },
      });
    }
    await server
      .post(`/reservations/${id}/pay`)
      .set(INTERNAL_USER_HEADER, userId)
      .set(IDEMPOTENCY_KEY_HEADER, key)
      .send({ demoFault: 'invalid' })
      .expect(400, {
        error: {
          code: 'invalid_request',
          message: ERROR_CODES.invalid_request.message,
        },
      });
    const otherId = randomUUID();
    const notFound = {
      error: {
        code: 'reservation_not_found',
        message: ERROR_CODES.reservation_not_found.message,
      },
    };
    await pay(id, otherId, key).expect(404, notFound);
    await get(id, otherId).expect(404, notFound);
    await pay(randomUUID(), userId, key).expect(404, notFound);
    expect(await outbox(id)).toEqual([]);
    expect((await get(id, userId).expect(200)).body.reservation.status).toBe(
      'HELD',
    );
  });

  it.each([
    ['CONFIRMED', 'confirmed', null, 'A5'],
    ['CANCELLED', 'payment_rejected', 'gateway_error', 'A6'],
    ['EXPIRED', 'payment_expired', null, 'A7'],
    ['DEMO_EXPIRED', 'confirmed', null, 'A8'],
  ] as const)(
    'repite el pago en %s con los campos reales y tiempo cero',
    async (status, statusReason, paymentRejectionReason, seat) => {
      const { id, userId, key } = await hold([seat]);
      await pay(id, userId, key).expect(202);
      const messages = await outbox(id);
      const confirmedAt = statusReason === 'confirmed' ? new Date() : null;
      await db
        .updateTable('reservations')
        .set({
          status,
          status_reason: statusReason,
          payment_rejection_reason: paymentRejectionReason,
          confirmed_at: confirmedAt,
          expires_at: sql<Date>`now() + interval '1 minute'`,
        })
        .where('id', '=', id)
        .execute();
      for (const response of [
        await pay(id, userId, key).expect(202),
        await get(id, userId).expect(200),
      ]) {
        expect(response.body.reservation).toMatchObject({
          id,
          status,
          statusReason,
          paymentRejectionReason,
          confirmedAt: confirmedAt?.toISOString() ?? null,
          secondsLeft: 0,
        });
      }
      await pay(id, userId, randomUUID()).expect(409, {
        error: {
          code: 'payment_already_started',
          message: ERROR_CODES.payment_already_started.message,
          reservationId: id,
          status,
        },
      });
      expect(await outbox(id)).toEqual(messages);
    },
  );

  it('rechaza el pago de una reserva final sin clave guardada', async () => {
    const { id, userId, key } = await hold(['B1']);
    await server
      .delete(`/reservations/${id}`)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(204);
    const messages = await outbox(id);
    await pay(id, userId, key).expect(409, {
      error: {
        code: 'payment_already_started',
        message: ERROR_CODES.payment_already_started.message,
        reservationId: id,
        status: 'CANCELLED',
      },
    });
    expect(await outbox(id)).toEqual(messages);
  });
});
