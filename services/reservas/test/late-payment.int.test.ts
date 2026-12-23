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
  PaymentsRefundSchema,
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
import { ExpirySweeper } from '../src/sweep/expiry.sweeper';

jest.setTimeout(180_000);
const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const buyer = { name: 'Invitado', email: 'guest@demo.local' };
const event = {
  name: 'Gala de Verano',
  startsAt: '2028-01-22T23:00:00Z',
  priceClp: 18000,
};
// Igual que el lock de `ExpirySweeper` (services/reservas/src/sweep/expiry.sweeper.ts).
// Se limpia entre repeticiones de la prueba de concurrencia para que cada una
// corra su propia carrera barrido-vs-pago, en vez de que el lock de 4.5 s de
// una repetición anterior haga que el barrido no intente nada en la siguiente.
const SWEEP_LOCK_KEY = 'reservas:sweep-lock';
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

function raceSeatId(index: number): string {
  const row = String.fromCharCode('B'.charCodeAt(0) + Math.floor(index / 14));
  const column = (index % 14) + 1;
  return `${row}${column}`;
}

describe('Pago tardío sobre una reserva vencida', () => {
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
        MESSAGE_TYPES.PAYMENT_REFUNDED,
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

  function refunded(
    booking: Awaited<ReturnType<typeof pending>>,
    causationId: string,
  ) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENT_REFUNDED,
      correlationId: booking.correlationId,
      causationId,
      payload: {
        reservationId: booking.reservation.id,
        refundId: randomUUID(),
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

  async function sweepOnce() {
    await redisClient.del(SWEEP_LOCK_KEY);
    return app.get(ExpirySweeper).runOnce();
  }

  async function expireViaSweep(id: string) {
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', id)
      .execute();
    await sweepOnce();
  }

  it('pide un reembolso cuando el pago llega después del vencimiento, sin tocar los asientos', async () => {
    const booking = await pending(['A1']);
    const { id } = booking.reservation;
    await expireViaSweep(id);
    const beforeSeats = await seats(['A1']);
    expect((await reservation(id)).status).toBe('EXPIRED');

    const message = approved(booking);
    await publish(message);

    const stored = await reservation(id);
    expect(stored).toMatchObject({ status: 'EXPIRED', refund_status: 'requested' });
    expect(await seats(['A1'])).toEqual(beforeSeats);

    const rows = await outbox(id, MESSAGE_TYPES.PAYMENTS_REFUND);
    expect(rows).toHaveLength(1);
    expect(PaymentsRefundSchema.parse(rows[0].payload)).toMatchObject({
      messageId: rows[0].id,
      correlationId: booking.correlationId,
      causationId: message.messageId,
      payload: { reservationId: id },
    });
    await assertInvariant();
  });

  it('un segundo pago aprobado (otro messageId) no pide otro reembolso', async () => {
    const booking = await pending(['A2']);
    const { id } = booking.reservation;
    await expireViaSweep(id);

    const first = approved(booking);
    await publish(first);
    expect(await outbox(id, MESSAGE_TYPES.PAYMENTS_REFUND)).toHaveLength(1);

    const second = approved(booking);
    expect(second.messageId).not.toBe(first.messageId);
    await publish(second);

    expect(await outbox(id, MESSAGE_TYPES.PAYMENTS_REFUND)).toHaveLength(1);
    expect(await reservation(id)).toMatchObject({
      status: 'EXPIRED',
      refund_status: 'requested',
    });
    await assertInvariant();
  });

  it('un reembolso confirmado pasa el refundStatus a done; repetido no cambia nada', async () => {
    const booking = await pending(['A3']);
    const { id } = booking.reservation;
    await expireViaSweep(id);

    const approvedMessage = approved(booking);
    await publish(approvedMessage);
    const refundCommand = (await outbox(id, MESSAGE_TYPES.PAYMENTS_REFUND))[0];
    expect(refundCommand).toBeDefined();

    const first = refunded(booking, refundCommand.id);
    await publish(first);
    const stored = await reservation(id);
    expect(stored).toMatchObject({ status: 'EXPIRED', refund_status: 'done' });

    const second = refunded(booking, refundCommand.id);
    await publish(second);
    expect(await reservation(id)).toEqual(stored);
    await assertInvariant();
  });

  it(
    'barrido y pago aprobado en paralelo sobre una reserva vencida: siempre uno de los dos resultados, nunca otra cosa (20 repeticiones)',
    async () => {
      for (let i = 0; i < 20; i += 1) {
        const seatId = raceSeatId(i);
        const booking = await pending([seatId]);
        const { id } = booking.reservation;
        await db
          .updateTable('reservations')
          .set({ expires_at: sql<Date>`now() - interval '1 second'` })
          .where('id', '=', id)
          .execute();

        const message = approved(booking);
        await redisClient.del(SWEEP_LOCK_KEY);
        await Promise.all([
          app.get(ExpirySweeper).runOnce(),
          publish(message),
        ]);

        const stored = await reservation(id);
        const refundRows = await outbox(id, MESSAGE_TYPES.PAYMENTS_REFUND);
        if (stored.status === 'CONFIRMED') {
          expect(refundRows).toHaveLength(0);
        } else {
          expect(stored.status).toBe('EXPIRED');
          expect(stored.refund_status).toBe('requested');
          expect(refundRows).toHaveLength(1);
        }
        await assertInvariant();
      }
    },
  );
});
