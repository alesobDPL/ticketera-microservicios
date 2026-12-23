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
import { MESSAGE_TYPES } from '@ticketera/contracts';
import { assertTopology, buildEnvelope } from '@ticketera/messaging';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { sql } from 'kysely';
import { PinoLogger } from 'nestjs-pino';
import pino from 'pino';
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { REDIS, ReservasRedis } from '../src/redis';
import { ReservationsService } from '../src/reservations/reservations.service';
import { ExpirySweeper } from '../src/sweep/expiry.sweeper';

jest.setTimeout(120_000);
const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const invariant = readFileSync(
  resolve(__dirname, '../../../load/k6/invariant.sql'),
  'utf8',
)
  .split(';')
  .filter((query) => query.trim());

describe('Invariante de la saga de pago', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let redis: StartedRedisContainer;
  let app: NestExpressApplication;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  const log = jest.fn();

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
      ],
      prefetch: 10,
    });
    jest
      .spyOn(PinoLogger.prototype, 'logger', 'get')
      .mockReturnValue(pino<string>({ level: 'info' }, { write: log }));
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        RABBITMQ_URL: rabbitUrl,
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'false',
        OUTBOX_RELAY_ENABLED: 'false',
        LOG_LEVEL: 'info',
      }),
    );
    await app.init();
  }, 240_000);

  afterAll(async () => {
    try {
      await app?.close();
      await broker?.close();
    } finally {
      jest.restoreAllMocks();
      await Promise.all([rabbit?.stop(), redis?.stop(), postgres?.stop()]);
    }
  });

  it('mantiene un resultado coherente cuando el barrido y la aprobación compiten 20 veces', async () => {
    const db = app.get(ReservasDatabase);
    const service = app.get(ReservationsService);
    const redisClient = app.get<ReservasRedis>(REDIS);
    const sweeper = app.get(ExpirySweeper);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await redisClient.del('reservas:sweep-lock');
      const { seat_id: seatId } = await db
        .selectFrom('event_seats')
        .select('seat_id')
        .where('event_id', '=', eventId)
        .where('status', '=', 'available')
        .orderBy('seat_id')
        .executeTakeFirstOrThrow();
      const userId = randomUUID();
      const correlationId = randomUUID();
      const {
        reservation: { id },
      } = await service.hold(
        userId,
        {
          eventId,
          seatIds: [seatId],
          buyer: { name: 'Invitado', email: 'guest@demo.local', type: 'guest' },
          event: {
            name: 'Gala de Verano',
            startsAt: '2028-01-22T23:00:00Z',
            priceClp: 18000,
          },
        },
        correlationId,
      );
      await service.pay(userId, id, randomUUID(), { demoFault: 'none' });
      const command = await db
        .selectFrom('outbox')
        .select('id')
        .where('type', '=', MESSAGE_TYPES.PAYMENTS_CHARGE)
        .where(sql<string>`payload->'payload'->>'reservationId'`, '=', id)
        .executeTakeFirstOrThrow();
      await db
        .updateTable('reservations')
        .set({ expires_at: sql<Date>`now() - interval '1 second'` })
        .where('id', '=', id)
        .execute();
      const message = buildEnvelope({
        type: MESSAGE_TYPES.PAYMENT_APPROVED,
        correlationId,
        causationId: command.id,
        payload: {
          reservationId: id,
          chargeId: randomUUID(),
          providerChargeId: 'proveedor-1',
        },
      });
      publisher.publish(
        'ticketera',
        message.type,
        Buffer.from(JSON.stringify(message)),
        { persistent: true },
      );
      const [result] = await Promise.all([
        sweeper.runOnce(),
        publisher.waitForConfirms(),
      ]);
      const deadline = Date.now() + 15_000;
      let processed = await db
        .selectFrom('processed_messages')
        .select('message_id')
        .where('message_id', '=', message.messageId)
        .executeTakeFirst();
      while (!processed && Date.now() < deadline) {
        await delay(25);
        processed = await db
          .selectFrom('processed_messages')
          .select('message_id')
          .where('message_id', '=', message.messageId)
          .executeTakeFirst();
      }
      expect(processed).toBeDefined();
      const { refund_status: refundStatus, ...row } = await db
        .selectFrom('reservations')
        .select(['status', 'status_reason', 'refund_status'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      const seat = await db
        .selectFrom('event_seats')
        .select(['status', 'reservation_id'])
        .where('event_id', '=', eventId)
        .where('seat_id', '=', seatId)
        .executeTakeFirstOrThrow();
      const events = await db
        .selectFrom('outbox')
        .select('type')
        .where(sql<string>`payload->'payload'->>'reservationId'`, '=', id)
        .where('type', 'in', [
          MESSAGE_TYPES.RESERVATION_CONFIRMED,
          MESSAGE_TYPES.RESERVATION_EXPIRED,
        ])
        .execute();
      expect(result.skipped).toBe(false);
      if (row.status === 'CONFIRMED') {
        expect(row.status_reason).toBe('confirmed');
        expect(seat).toEqual({ status: 'sold', reservation_id: id });
        expect(events).toEqual([{ type: MESSAGE_TYPES.RESERVATION_CONFIRMED }]);
        expect(result.expired).toBe(0);
      } else {
        expect(row).toEqual({
          status: 'EXPIRED',
          status_reason: 'payment_expired',
        });
        expect(seat).toEqual({ status: 'available', reservation_id: null });
        expect(events).toEqual([{ type: MESSAGE_TYPES.RESERVATION_EXPIRED }]);
        expect(result.expired).toBe(1);
        expect(refundStatus).toBe('requested');
        const refunds = await db
          .selectFrom('outbox')
          .select('id')
          .where('type', '=', MESSAGE_TYPES.PAYMENTS_REFUND)
          .where(sql<string>`payload->'payload'->>'reservationId'`, '=', id)
          .execute();
        expect(refunds).toHaveLength(1);
      }
      for (const query of invariant)
        expect((await sql.raw(query).execute(db)).rows).toEqual([]);
    }
  });
});
