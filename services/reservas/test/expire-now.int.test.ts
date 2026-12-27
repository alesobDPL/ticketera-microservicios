import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_HEADER,
  MESSAGE_TYPES,
  ReservationExpiredSchema,
  ReservationResponseSchema,
  type F3Message,
} from '@ticketera/contracts';
import { assertTopology, buildEnvelope } from '@ticketera/messaging';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { sql } from 'kysely';
import request from 'supertest';
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { handleExpireFailure } from '../src/reservations/errors';
import { ReservationsService } from '../src/reservations/reservations.service';

jest.setTimeout(180_000);
const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const buyer = { name: 'Invitado', email: 'guest@demo.local' };
const event = {
  name: 'Gala de Verano',
  startsAt: '2028-01-22T23:00:00Z',
  priceClp: 18000,
};
const invariant = readFileSync(
  resolve(__dirname, '../../../load/k6/invariant.sql'),
  'utf8',
)
  .split(';')
  .filter((query) => query.trim());

async function eventually(check: () => Promise<unknown>) {
  const deadline = Date.now() + 15_000;
  do {
    if (await check()) return;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error('Tiempo agotado al esperar el resultado');
}

// Cada bloque de 20 repeticiones usa su propio rango de filas para no chocar
// con los asientos de las pruebas anteriores ni entre sí.
function raceSeatId(rowOffset: number, index: number): string {
  const row = String.fromCharCode(
    'B'.charCodeAt(0) + rowOffset + Math.floor(index / 14),
  );
  const column = (index % 14) + 1;
  return `${row}${column}`;
}

describe('Vencer reserva ya (botón demo)', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let redis: StartedRedisContainer;
  let app: NestExpressApplication;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let db: ReservasDatabase;
  let service: ReservationsService;
  let server: ReturnType<typeof request>;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withExposedPorts(5672, 15672)
      .withWaitStrategy(
        Wait.forHttp(
          '/api/health/checks/ready-to-serve-clients',
          15672,
        ).withBasicCredentials('guest', 'guest'),
      )
      .withStartupTimeout(90_000)
      .start();
    const rabbitUrl = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    broker = await connect(rabbitUrl);
    publisher = await broker.createConfirmChannel();
    await assertTopology(publisher, {
      service: 'reservas',
      queue: 'events',
      bindings: [
        MESSAGE_TYPES.PAYMENT_APPROVED,
        MESSAGE_TYPES.PAYMENT_REJECTED,
        MESSAGE_TYPES.PAYMENT_REFUNDED,
      ],
      prefetch: 10,
    });
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        RABBITMQ_URL: rabbitUrl,
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'false',
        OUTBOX_RELAY_ENABLED: 'false',
        LOG_LEVEL: 'silent',
      }),
    );
    await app.init();
    server = request(app.getHttpServer());
    db = app.get(ReservasDatabase);
    service = app.get(ReservationsService);
    await eventually(
      async () =>
        (await publisher.checkQueue('reservas.events')).consumerCount > 0,
    );
  }, 240_000);

  afterAll(async () => {
    try {
      await app?.close();
      await broker?.close();
    } finally {
      await Promise.all([rabbit?.stop(), redis?.stop(), postgres?.stop()]);
    }
  });

  async function holdSeat(seatIds: string[], userId = randomUUID()) {
    const correlationId = randomUUID();
    const { reservation } = await service.hold(
      userId,
      { eventId, seatIds, buyer: { ...buyer, type: 'guest' }, event },
      correlationId,
    );
    return { id: reservation.id, userId, correlationId };
  }

  function payVia(id: string, userId: string) {
    return service.pay(userId, id, randomUUID(), { demoFault: 'none' });
  }

  async function chargeCommandId(id: string) {
    const command = await db
      .selectFrom('outbox')
      .select('id')
      .where(
        sql<string>`payload->'payload'->>'reservationId'`,
        '=',
        id,
      )
      .where('type', '=', MESSAGE_TYPES.PAYMENTS_CHARGE)
      .executeTakeFirstOrThrow();
    return command.id;
  }

  function approvedMessage(
    id: string,
    correlationId: string,
    causationId: string,
  ) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENT_APPROVED,
      correlationId,
      causationId,
      payload: {
        reservationId: id,
        chargeId: randomUUID(),
        providerChargeId: 'proveedor-1',
      },
    });
  }

  async function publish(message: F3Message) {
    publisher.publish(
      'ticketera',
      message.type,
      Buffer.from(JSON.stringify(message)),
      { persistent: true },
    );
    await publisher.waitForConfirms();
    await eventually(() =>
      db
        .selectFrom('processed_messages')
        .select('message_id')
        .where('message_id', '=', message.messageId)
        .executeTakeFirst(),
    );
  }

  function reservation(id: string) {
    return db
      .selectFrom('reservations')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  }

  function seats(ids: string[]) {
    return db
      .selectFrom('event_seats')
      .select(['status', 'reservation_id'])
      .where('event_id', '=', eventId)
      .where('seat_id', 'in', ids)
      .orderBy('seat_id')
      .execute();
  }

  function outbox(id: string, type: string) {
    return db
      .selectFrom('outbox')
      .selectAll()
      .where('type', '=', type)
      .where(sql<string>`payload->'payload'->>'reservationId'`, '=', id)
      .execute();
  }

  async function assertInvariant() {
    for (const query of invariant) {
      expect((await sql.raw(query).execute(db)).rows).toEqual([]);
    }
  }

  function expireNow(id: string, userId: string) {
    return server.post(`/reservations/${id}/expire`).set(
      INTERNAL_USER_HEADER,
      userId,
    );
  }

  it('vence una retención HELD, libera el asiento y emite reservation.expired', async () => {
    const { id, userId } = await holdSeat(['F1']);

    const { body } = await expireNow(id, userId).expect(200);

    expect(ReservationResponseSchema.parse(body).reservation).toMatchObject({
      status: 'EXPIRED',
      statusReason: 'hold_expired',
      secondsLeft: 0,
    });
    expect(await seats(['F1'])).toEqual([
      { status: 'available', reservation_id: null },
    ]);
    const stored = await reservation(id);
    expect(stored.expires_at.getTime()).toBeLessThanOrEqual(Date.now());
    const rows = await outbox(id, MESSAGE_TYPES.RESERVATION_EXPIRED);
    expect(rows).toHaveLength(1);
    expect(ReservationExpiredSchema.parse(rows[0].payload).payload).toEqual({
      reservationId: id,
      eventId,
      reason: 'hold_expired',
    });
    await assertInvariant();
  });

  it('vence un pago pendiente; un payment.approved tardío pide un solo reembolso', async () => {
    const { id, userId, correlationId } = await holdSeat(['F2']);
    await payVia(id, userId);
    const commandId = await chargeCommandId(id);

    const { body } = await expireNow(id, userId).expect(200);
    expect(body.reservation).toMatchObject({
      status: 'EXPIRED',
      statusReason: 'payment_expired',
    });
    expect(await outbox(id, MESSAGE_TYPES.RESERVATION_EXPIRED)).toHaveLength(
      1,
    );

    await publish(approvedMessage(id, correlationId, commandId));

    const stored = await reservation(id);
    expect(stored).toMatchObject({
      status: 'EXPIRED',
      refund_status: 'requested',
    });
    expect(await outbox(id, MESSAGE_TYPES.PAYMENTS_REFUND)).toHaveLength(1);
    await assertInvariant();
  });

  it('repetir el vencimiento es idempotente: 200 y ningún mensaje nuevo', async () => {
    const { id, userId } = await holdSeat(['F3']);
    await expireNow(id, userId).expect(200);
    expect(await outbox(id, MESSAGE_TYPES.RESERVATION_EXPIRED)).toHaveLength(
      1,
    );

    const { body } = await expireNow(id, userId).expect(200);

    expect(body.reservation).toMatchObject({ status: 'EXPIRED' });
    expect(await outbox(id, MESSAGE_TYPES.RESERVATION_EXPIRED)).toHaveLength(
      1,
    );
    await assertInvariant();
  });

  it('una reserva CONFIRMED responde 409 reservation_not_expirable con su status', async () => {
    const { id, userId, correlationId } = await holdSeat(['F4']);
    await payVia(id, userId);
    const commandId = await chargeCommandId(id);
    await publish(approvedMessage(id, correlationId, commandId));
    expect((await reservation(id)).status).toBe('CONFIRMED');

    await expireNow(id, userId).expect(409, {
      error: {
        code: 'reservation_not_expirable',
        message: ERROR_CODES.reservation_not_expirable.message,
        status: 'CONFIRMED',
      },
    });

    expect((await reservation(id)).status).toBe('CONFIRMED');
    await assertInvariant();
  });

  it('oculta la reserva de otro usuario: 404 sin cambios', async () => {
    const { id } = await holdSeat(['F5']);

    await expireNow(id, randomUUID()).expect(404, {
      error: {
        code: 'reservation_not_found',
        message: ERROR_CODES.reservation_not_found.message,
      },
    });

    expect((await reservation(id)).status).toBe('HELD');
    await assertInvariant();
  });

  it.each([
    ['de la reserva', 'F6'],
    ['del asiento', 'F7'],
  ])(
    'con la fila %s bloqueada responde 503 sin cambios y al soltarla vence',
    async (locked, seatId) => {
      const { id, userId } = await holdSeat([seatId]);
      const before = await reservation(id);

      await db.transaction().execute(async (trx) => {
        if (locked === 'de la reserva') {
          await trx
            .selectFrom('reservations')
            .select('id')
            .where('id', '=', id)
            .forUpdate()
            .execute();
        } else {
          await trx
            .selectFrom('event_seats')
            .select('seat_id')
            .where('reservation_id', '=', id)
            .forUpdate()
            .execute();
        }

        await expireNow(id, userId).expect(503, {
          error: {
            code: 'reservations_unavailable',
            message: ERROR_CODES.reservations_unavailable.message,
          },
        });
      });

      expect(await reservation(id)).toEqual(before);
      expect(await seats([seatId])).toEqual([
        { status: 'held', reservation_id: id },
      ]);
      expect(await outbox(id, MESSAGE_TYPES.RESERVATION_EXPIRED)).toHaveLength(
        0,
      );

      const { body } = await expireNow(id, userId).expect(200);
      expect(body.reservation).toMatchObject({ status: 'EXPIRED' });
      expect(await seats([seatId])).toEqual([
        { status: 'available', reservation_id: null },
      ]);
      await assertInvariant();
    },
  );

  it.each(['55P03', '40P01'])(
    'el error %s de PostgreSQL es reintentable; cualquier otro se propaga',
    (code) => {
      expect(() =>
        handleExpireFailure(Object.assign(new Error('bloqueo'), { code })),
      ).toThrow(ERROR_CODES.reservations_unavailable.message);
      const other = Object.assign(new Error('otro'), { code: '57014' });
      expect(() => handleExpireFailure(other)).toThrow(other);
    },
  );

  it(
    'vencer ya en paralelo con pay siempre termina EXPIRED (20 repeticiones)',
    async () => {
      for (let i = 0; i < 20; i += 1) {
        const seatId = raceSeatId(0, i);
        const { id, userId } = await holdSeat([seatId]);

        const [expireResponse, payResponse] = await Promise.all([
          expireNow(id, userId),
          server
            .post(`/reservations/${id}/pay`)
            .set(INTERNAL_USER_HEADER, userId)
            .set(IDEMPOTENCY_KEY_HEADER, randomUUID())
            .send({ demoFault: 'none' }),
        ]);

        expect(expireResponse.status).toBe(200);
        expect([202, 409]).toContain(payResponse.status);
        const stored = await reservation(id);
        expect(stored.status).toBe('EXPIRED');
        expect(['hold_expired', 'payment_expired']).toContain(
          stored.status_reason,
        );
        expect(await seats([seatId])).toEqual([
          { status: 'available', reservation_id: null },
        ]);
        await assertInvariant();
      }
    },
  );

  it(
    'vencer ya en paralelo con payment.approved: un único resultado coherente (20 repeticiones)',
    async () => {
      for (let i = 0; i < 20; i += 1) {
        const seatId = raceSeatId(2, i);
        const { id, userId, correlationId } = await holdSeat([seatId]);
        await payVia(id, userId);
        const commandId = await chargeCommandId(id);
        const message = approvedMessage(id, correlationId, commandId);

        const [expireResponse] = await Promise.all([
          expireNow(id, userId),
          publish(message),
        ]);

        const stored = await reservation(id);
        const refundRows = await outbox(id, MESSAGE_TYPES.PAYMENTS_REFUND);
        if (stored.status === 'CONFIRMED') {
          expect(expireResponse.status).toBe(409);
          expect(refundRows).toHaveLength(0);
        } else {
          expect(stored.status).toBe('EXPIRED');
          expect(stored.refund_status).toBe('requested');
          expect(refundRows).toHaveLength(1);
          expect(expireResponse.status).toBe(200);
        }
        await assertInvariant();
      }
    },
  );
});
