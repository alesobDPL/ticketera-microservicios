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
  MESSAGE_TYPES,
  ReservationConfirmedSchema,
  ReservationCancelledSchema,
  type F3Message,
} from '@ticketera/contracts';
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
import { AvailabilityCache } from '../src/seats/availability.cache';
import { ExpirySweeper } from '../src/sweep/expiry.sweeper';

jest.setTimeout(120_000);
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

describe('Consumidor del resultado del pago', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let redis: StartedRedisContainer;
  let app: NestExpressApplication;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let db: ReservasDatabase;
  let redisClient: ReservasRedis;
  let service: ReservationsService;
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
    const logger = pino<string>({ level: 'info' }, { write: log });
    jest.spyOn(PinoLogger.prototype, 'logger', 'get').mockReturnValue(logger);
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
    db = app.get(ReservasDatabase);
    redisClient = app.get(REDIS);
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
      jest.restoreAllMocks();
      await Promise.all([rabbit?.stop(), redis?.stop(), postgres?.stop()]);
    }
  });

  async function pending(seatIds: string[]) {
    const userId = randomUUID();
    const correlationId = randomUUID();
    const { reservation } = await service.hold(
      userId,
      { eventId, seatIds, buyer: { ...buyer, type: 'guest' }, event },
      correlationId,
    );
    await service.pay(userId, reservation.id, randomUUID(), {
      demoFault: 'none',
    });
    const command = await db
      .selectFrom('outbox')
      .select('id')
      .where(
        sql<string>`payload->'payload'->>'reservationId'`,
        '=',
        reservation.id,
      )
      .where('type', '=', MESSAGE_TYPES.PAYMENTS_CHARGE)
      .executeTakeFirstOrThrow();
    return { reservation, correlationId, commandId: command.id };
  }

  function approved(booking: Awaited<ReturnType<typeof pending>>) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENT_APPROVED,
      correlationId: booking.correlationId,
      causationId: booking.commandId,
      payload: {
        reservationId: booking.reservation.id,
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
    for (const query of invariant)
      expect((await sql.raw(query).execute(db)).rows).toEqual([]);
  }

  it('confirma, vende los asientos y escribe el evento con los datos guardados; invalida después del commit', async () => {
    const booking = await pending(['A1', 'A2']);
    const { id } = booking.reservation;
    const cache = app.get(AvailabilityCache);
    await cache.getAvailability();
    await cache.getSeatStates(eventId);
    const eventKey = `seat-states:${eventId}`;
    await redisClient.expire(eventKey, 60);
    await redisClient.expire('availability', 60);
    const invalidate = cache.invalidate.bind(cache);
    const observed = jest
      .spyOn(cache, 'invalidate')
      .mockImplementation(async (ids) => {
        expect((await reservation(id)).status).toBe('CONFIRMED');
        expect(
          await outbox(id, MESSAGE_TYPES.RESERVATION_CONFIRMED),
        ).toHaveLength(1);
        await invalidate(ids);
      });
    const message = approved(booking);
    try {
      await publish(message);
      await eventually(
        async () => (await redisClient.exists(eventKey, 'availability')) === 0,
      );
      expect(observed).toHaveBeenCalledWith([eventId]);
    } finally {
      observed.mockRestore();
    }
    const stored = await reservation(id);
    expect(stored).toMatchObject({
      status: 'CONFIRMED',
      status_reason: 'confirmed',
      confirmed_at: expect.any(Date),
    });
    expect(await seats(['A1', 'A2'])).toEqual(
      Array(2).fill({ status: 'sold', reservation_id: id }),
    );
    const rows = await outbox(id, MESSAGE_TYPES.RESERVATION_CONFIRMED);
    expect(rows).toHaveLength(1);
    expect(ReservationConfirmedSchema.parse(rows[0].payload)).toMatchObject({
      messageId: rows[0].id,
      correlationId: booking.correlationId,
      causationId: message.messageId,
      payload: {
        reservationId: id,
        buyer,
        event: {
          id: eventId,
          name: event.name,
          startsAt: new Date(event.startsAt).toISOString(),
        },
        seats: booking.reservation.seats,
        totalClp: 36000,
        confirmedAt: stored.confirmed_at?.toISOString(),
      },
    });
    await assertInvariant();
    await publish(message);
    await eventually(async () =>
      log.mock.calls.some(
        ([line]) =>
          String(line).includes('duplicado ignorado') &&
          String(line).includes(message.messageId),
      ),
    );
    expect(await outbox(id, MESSAGE_TYPES.RESERVATION_CONFIRMED)).toEqual(rows);
    const later = approved(booking);
    await publish(later);
    expect(await reservation(id)).toEqual(stored);
    expect(await outbox(id, MESSAGE_TYPES.RESERVATION_CONFIRMED)).toEqual(rows);
    await assertInvariant();
  });

  it('cancela un pago rechazado y libera sus asientos', async () => {
    const booking = await pending(['A3']);
    const { id } = booking.reservation;
    const message = buildEnvelope({
      type: MESSAGE_TYPES.PAYMENT_REJECTED,
      correlationId: booking.correlationId,
      causationId: booking.commandId,
      payload: {
        reservationId: id,
        chargeId: randomUUID(),
        reason: 'gateway_error',
      },
    });
    await publish(message);
    expect(await reservation(id)).toMatchObject({
      status: 'CANCELLED',
      status_reason: 'payment_rejected',
      payment_rejection_reason: 'gateway_error',
    });
    expect(await seats(['A3'])).toEqual([
      { status: 'available', reservation_id: null },
    ]);
    const rows = await outbox(id, MESSAGE_TYPES.RESERVATION_CANCELLED);
    expect(rows).toHaveLength(1);
    expect(ReservationCancelledSchema.parse(rows[0].payload)).toMatchObject({
      causationId: message.messageId,
      correlationId: booking.correlationId,
      payload: { reservationId: id, eventId, reason: 'payment_rejected' },
    });
    await assertInvariant();
  });

  it('registra como error el pago tardío y lo marca procesado sin cambiar la reserva', async () => {
    const booking = await pending(['A4']);
    const { id } = booking.reservation;
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', id)
      .execute();
    await app.get(ExpirySweeper).runOnce();
    const stored = await reservation(id);
    expect(stored.status).toBe('EXPIRED');
    const message = approved(booking);
    await publish(message);
    expect(await reservation(id)).toEqual(stored);
    expect(await seats(['A4'])).toEqual([
      { status: 'available', reservation_id: null },
    ]);
    expect(await outbox(id, MESSAGE_TYPES.RESERVATION_CONFIRMED)).toEqual([]);
    await eventually(async () =>
      log.mock.calls.some(
        ([line]) =>
          String(line).includes('"level":50') &&
          String(line).includes(message.messageId) &&
          String(line).includes(message.correlationId),
      ),
    );
    await assertInvariant();
  });
});
