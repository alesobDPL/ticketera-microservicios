import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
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
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_HEADER,
  MESSAGE_TYPES,
  ReservationConfirmedSchema,
  ReservationResponseSchema,
  type F3Message,
  type Heartbeat,
  type Trace,
  type TraceStatus,
} from '@ticketera/contracts';
import {
  assertTopology,
  buildEnvelope,
  createAmqpConnection,
  createTraceConsumer,
} from '@ticketera/messaging';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { sql } from 'kysely';
import pino from 'pino';
import request from 'supertest';
import {
  GenericContainer,
  getContainerRuntimeClient,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { REDIS, ReservasRedis } from '../src/redis';
import { ReservationsService } from '../src/reservations/reservations.service';
import { DemoExpirySweeper } from '../src/sweep/demo-expiry.sweeper';
import { ExpirySweeper } from '../src/sweep/expiry.sweeper';

jest.setTimeout(180_000);

const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const buyer = { name: 'Invitada Telemetría', email: 'telemetria@demo.local' };
const event = {
  name: 'Gala de Verano',
  startsAt: '2028-01-22T23:00:00Z',
  priceClp: 18000,
};

type Row = [TraceStatus, string];
const HELD = (labels: string): Row => [
  'started',
  `Asientos ${labels} retenidos`,
];
const PAYING: Row = ['ok', 'Saga iniciada: payments.charge al outbox'];
const APPROVED: Row = ['ok', 'Pago aprobado: asientos vendidos'];

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Puerto de prueba no disponible');
    return address.port;
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  }
}

async function eventually<T>(
  read: () => T | Promise<T>,
  description: string,
  timeoutMs = 20_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await read();
    if (result) return result;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

describe('Telemetría demo de reservas', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let rabbit: StartedTestContainer | undefined;
  let app: NestExpressApplication | undefined;
  let listener: ReturnType<typeof createAmqpConnection> | undefined;
  let consumer: ReturnType<typeof createTraceConsumer> | undefined;
  let broker: ChannelModel | undefined;
  let publisher: ConfirmChannel;
  let db: ReservasDatabase;
  let redisClient: ReservasRedis;
  let service: ReservationsService;
  const received: (Trace | Heartbeat)[] = [];

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withExposedPorts(15672, { container: 5672, host: await freePort() })
      .withWaitStrategy(
        Wait.forHttp(
          '/api/health/checks/ready-to-serve-clients',
          15672,
        ).withBasicCredentials('guest', 'guest'),
      )
      .withStartupTimeout(90_000)
      .withAutoRemove(false)
      .start();
    const rabbitUrl = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;

    // El consumidor de prueba se liga antes de crear la aplicación.
    const logger = pino({ enabled: false });
    listener = createAmqpConnection({ url: rabbitUrl, logger });
    await listener.connect({ timeout: 10_000 });
    consumer = createTraceConsumer({
      connection: listener,
      logger,
      onMessage: (message) => received.push(message),
    });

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
    db = app.get(ReservasDatabase);
    redisClient = app.get(REDIS);
    service = app.get(ReservationsService);
    await eventually(
      async () =>
        (await publisher.checkQueue('reservas.events')).consumerCount > 0,
      'el consumidor de reservas',
    );
    // Un latido confirma que la conexión de la aplicación y el consumidor están listos.
    await eventually(
      () => received.some((message) => message.kind === 'heartbeat'),
      'el primer latido',
    );
  }, 240_000);

  afterAll(async () => {
    try {
      await app?.close();
      await consumer?.close();
      await listener?.close();
      // La última prueba reinicia el broker y esta conexión queda cerrada.
      await broker?.close().catch(() => undefined);
    } finally {
      await Promise.all([rabbit?.stop(), redis?.stop(), postgres?.stop()]);
    }
  });

  async function hold(seatIds: string[]) {
    const userId = randomUUID();
    const correlationId = randomUUID();
    const { reservation } = await service.hold(
      userId,
      { eventId, seatIds, buyer: { ...buyer, type: 'guest' }, event },
      correlationId,
    );
    const labels = reservation.seats.map(({ label }) => label).join(', ');
    return { id: reservation.id, userId, correlationId, labels };
  }

  type Booking = Awaited<ReturnType<typeof hold>>;

  async function pay(booking: Booking, key: string = randomUUID()) {
    await service.pay(booking.userId, booking.id, key, { demoFault: 'none' });
  }

  async function publish(message: F3Message) {
    publisher.publish(
      'ticketera',
      message.type,
      Buffer.from(JSON.stringify(message)),
      { persistent: true },
    );
    await publisher.waitForConfirms();
    await eventually(
      () =>
        db
          .selectFrom('processed_messages')
          .select('message_id')
          .where('message_id', '=', message.messageId)
          .executeTakeFirst(),
      `el procesamiento de ${message.type}`,
    );
  }

  function approve(booking: Booking) {
    return publish(
      buildEnvelope({
        type: MESSAGE_TYPES.PAYMENT_APPROVED,
        correlationId: booking.correlationId,
        causationId: randomUUID(),
        payload: {
          reservationId: booking.id,
          chargeId: randomUUID(),
          providerChargeId: 'proveedor-1',
        },
      }),
    );
  }

  async function expireDeadline(booking: Booking) {
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', booking.id)
      .execute();
    await redisClient.del('reservas:sweep-lock');
    await app!.get(ExpirySweeper).runOnce();
  }

  function tracesOf(reservationId: string): Trace[] {
    return received.filter(
      (message): message is Trace =>
        message.kind === 'trace' && message.reservationId === reservationId,
    );
  }

  async function expectTraces(booking: Booking, rows: Row[]) {
    await eventually(
      () => tracesOf(booking.id).length >= rows.length,
      `las ${rows.length} trazas de la reserva`,
    );
    await delay(200); // Deja llegar una traza de más, si la hubiera.
    const traces = tracesOf(booking.id);
    expect(traces.map(({ status, detail }) => [status, detail])).toEqual(rows);
    for (const trace of traces) {
      expect(trace).toMatchObject({
        service: 'reservas',
        step: 'reservas',
        userId: booking.userId,
        correlationId: booking.correlationId,
      });
      expect(JSON.stringify(trace)).not.toContain(buyer.email);
      expect(JSON.stringify(trace)).not.toContain(buyer.name);
    }
  }

  it('el latido llega con queueDepth y pasa a degraded si falla una dependencia', async () => {
    const beats = () =>
      received.filter(
        (message): message is Heartbeat => message.kind === 'heartbeat',
      );
    const up = await eventually(
      () =>
        beats().find(
          (beat) => beat.health === 'up' && beat.queueDepth !== null,
        ),
      'un latido sano con queueDepth',
    );
    expect(up).toMatchObject({
      service: 'reservas',
      breaker: null,
      queueDepth: 0,
    });

    const ping = jest
      .spyOn(redisClient, 'ping')
      .mockRejectedValue(new Error('Redis caído de prueba'));
    try {
      const degraded = await eventually(
        () => beats().find((beat) => beat.health === 'degraded'),
        'un latido degradado',
      );
      expect(degraded).toMatchObject({ service: 'reservas', breaker: null });
    } finally {
      ping.mockRestore();
    }
  });

  it('una compra aprobada deja sus trazas, repetir Pagar no las repite y la confirmación lleva userId', async () => {
    const booking = await hold(['F7', 'F8']);
    const key = randomUUID();
    await pay(booking, key);
    await pay(booking, key);
    await approve(booking);

    expect(booking.labels).toBe('F7, F8');
    await expectTraces(booking, [HELD('F7, F8'), PAYING, APPROVED]);
    const row = await db
      .selectFrom('outbox')
      .select('payload')
      .where('type', '=', MESSAGE_TYPES.RESERVATION_CONFIRMED)
      .where(sql<string>`payload->'payload'->>'reservationId'`, '=', booking.id)
      .executeTakeFirstOrThrow();
    expect(ReservationConfirmedSchema.parse(row.payload).payload.userId).toBe(
      booking.userId,
    );
  });

  it('una compra rechazada deja la compensación con el motivo', async () => {
    const booking = await hold(['A1']);
    await pay(booking);
    await publish(
      buildEnvelope({
        type: MESSAGE_TYPES.PAYMENT_REJECTED,
        correlationId: booking.correlationId,
        causationId: randomUUID(),
        payload: {
          reservationId: booking.id,
          chargeId: randomUUID(),
          reason: 'gateway_error',
        },
      }),
    );

    await expectTraces(booking, [
      HELD(booking.labels),
      PAYING,
      [
        'failed',
        'Compensación: pago rechazado (gateway_error), asientos liberados',
      ],
    ]);
  });

  it('soltar deja la traza del comprador', async () => {
    const booking = await hold(['A2']);
    await service.release(booking.userId, booking.id);

    await expectTraces(booking, [
      HELD(booking.labels),
      ['failed', 'Asientos liberados por el comprador'],
    ]);
  });

  it('vencer con el botón deja la traza de la retención vencida una sola vez', async () => {
    const booking = await hold(['A3']);
    await service.expireNow(booking.userId, booking.id);
    await service.expireNow(booking.userId, booking.id);

    await expectTraces(booking, [
      HELD(booking.labels),
      ['failed', 'Venció la retención: asientos liberados'],
    ]);
  });

  it('el barrido usa el texto según el motivo del vencimiento', async () => {
    const held = await hold(['A4']);
    const paying = await hold(['A5']);
    await pay(paying);
    await expireDeadline(held);
    await expireDeadline(paying);

    await expectTraces(held, [
      HELD(held.labels),
      ['failed', 'Venció la retención: asientos liberados'],
    ]);
    await expectTraces(paying, [
      HELD(paying.labels),
      PAYING,
      ['failed', 'Venció el plazo de pago: asientos liberados'],
    ]);
  });

  it('un pago tardío deja el reembolso pedido y hecho', async () => {
    const booking = await hold(['A6']);
    await pay(booking);
    await service.expireNow(booking.userId, booking.id);
    await approve(booking);
    await publish(
      buildEnvelope({
        type: MESSAGE_TYPES.PAYMENT_REFUNDED,
        correlationId: booking.correlationId,
        causationId: randomUUID(),
        payload: { reservationId: booking.id, refundId: randomUUID() },
      }),
    );

    await expectTraces(booking, [
      HELD(booking.labels),
      PAYING,
      ['failed', 'Venció el plazo de pago: asientos liberados'],
      ['retry', 'Pago tardío: se pide el reembolso'],
      ['failed', 'Venció; el cobro fue reembolsado'],
    ]);
  });

  it('una compra de demo vencida deja su traza', async () => {
    const booking = await hold(['A7']);
    await pay(booking);
    await approve(booking);
    await db
      .updateTable('reservations')
      .set({ confirmed_at: sql<Date>`now() - interval '31 minutes'` })
      .where('id', '=', booking.id)
      .execute();
    await redisClient.del('reservas:demo-sweep-lock');
    await app!.get(DemoExpirySweeper).runOnce();

    await expectTraces(booking, [
      HELD(booking.labels),
      PAYING,
      APPROVED,
      ['failed', 'Demo vencida: asientos liberados'],
    ]);
  });

  it('una retención que responde 409 no deja ninguna traza', async () => {
    const first = await hold(['A8']);
    const rejectedUser = randomUUID();
    await request(app!.getHttpServer())
      .post('/reservations')
      .set(INTERNAL_USER_HEADER, rejectedUser)
      .send({
        eventId,
        seatIds: ['A8'],
        buyer: { ...buyer, type: 'guest' },
        event,
      })
      .expect(409);
    // Una traza posterior sirve de marca: el canal conserva el orden.
    await service.release(first.userId, first.id);

    await expectTraces(first, [
      HELD(first.labels),
      ['failed', 'Asientos liberados por el comprador'],
    ]);
    expect(
      received.filter(
        (message) =>
          message.kind === 'trace' && message.userId === rejectedUser,
      ),
    ).toEqual([]);
  });

  it('con RabbitMQ detenido, retener responde 201 y pagar 202', async () => {
    const server = request(app!.getHttpServer());
    const { container } = await getContainerRuntimeClient();
    const runtime = container.getById(rabbit!.getId());
    const userId = randomUUID();
    await container.stop(runtime, { timeout: 10_000 });
    try {
      await eventually(
        async () => (await server.get('/health/ready')).status === 503,
        'la caída de RabbitMQ',
        30_000,
      );
      const { body } = await server
        .post('/reservations')
        .set(INTERNAL_USER_HEADER, userId)
        .send({
          eventId,
          seatIds: ['A9'],
          buyer: { ...buyer, type: 'guest' },
          event,
        })
        .expect(201);
      const { id } = ReservationResponseSchema.parse(body).reservation;
      await server
        .post(`/reservations/${id}/pay`)
        .set(INTERNAL_USER_HEADER, userId)
        .set(IDEMPOTENCY_KEY_HEADER, randomUUID())
        .send({ demoFault: 'none' })
        .expect(202);
    } finally {
      await container.start(runtime);
    }
    await eventually(
      async () => (await server.get('/health/ready')).status === 200,
      'la vuelta de RabbitMQ',
      150_000,
    );
  }, 300_000);
});
