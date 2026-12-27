import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MESSAGE_TYPES, type Heartbeat, type Trace } from '@ticketera/contracts';
import {
  assertTopology,
  buildEnvelope,
  createAmqpConnection,
  createTraceConsumer,
  type TopologyOptions,
} from '@ticketera/messaging';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RabbitMQContainer,
  type StartedRabbitMQContainer,
} from '@testcontainers/rabbitmq';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { PinoLogger } from 'nestjs-pino';
import pino from 'pino';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { readConfig } from '../src/config';
import { EntradasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { NotificationDispatcher } from '../src/notifications/notification.dispatcher';

jest.setTimeout(240_000);

const QUEUE: TopologyOptions = {
  service: 'entradas-avisos',
  queue: 'events',
  bindings: [MESSAGE_TYPES.RESERVATION_CONFIRMED, MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED],
  prefetch: 10,
};
const BUYER_NAME = 'Compradora Demo';
const BUYER_EMAIL = 'compradora@demo.local';

async function eventually<T>(
  read: () => T | Promise<T>,
  description: string,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + 20_000;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

function confirmedEnvelope(options: { userId?: string; seats?: number; email?: string } = {}) {
  const seats = options.seats ?? 2;
  return buildEnvelope({
    type: MESSAGE_TYPES.RESERVATION_CONFIRMED,
    correlationId: randomUUID(),
    payload: {
      reservationId: randomUUID(),
      buyer: { name: BUYER_NAME, email: options.email ?? BUYER_EMAIL },
      event: {
        id: randomUUID(),
        name: 'Gala de Verano',
        startsAt: '2028-01-22T23:00:00.000Z',
      },
      seats: Array.from({ length: seats }, (_, index) => ({
        seatId: `seat-${index}`,
        label: `F${index + 1}`,
      })),
      totalClp: 10_000 * seats,
      confirmedAt: new Date().toISOString(),
      ...(options.userId ? { userId: options.userId } : {}),
    },
  });
}

describe('Trazas y latido de entradas-avisos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
  let mailpit: StartedTestContainer | undefined;
  let app: NestExpressApplication;
  let db: EntradasDatabase;
  let dispatcher: NotificationDispatcher;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let observer: ReturnType<typeof createAmqpConnection>;
  let traceConsumer: { close(): Promise<void> };
  const traces: Trace[] = [];
  const heartbeats: Heartbeat[] = [];
  const infoMessages: unknown[] = [];
  let infoSpy: jest.SpiedFunction<typeof PinoLogger.prototype.info>;

  beforeAll(async () => {
    infoSpy = jest
      .spyOn(PinoLogger.prototype, 'info')
      .mockImplementation((...args: unknown[]) => {
        infoMessages.push(args[1]);
      });
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    rabbit = await new RabbitMQContainer('rabbitmq:4-management-alpine').start();
    mailpit = await new GenericContainer('axllent/mailpit:v1')
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forHttp('/', 8025))
      .withStartupTimeout(60_000)
      .start();
    const amqpUrl = rabbit.getAmqpUrl();

    const logger = pino({ level: 'silent' });
    observer = createAmqpConnection({ url: amqpUrl, logger });
    traceConsumer = createTraceConsumer({
      connection: observer,
      logger,
      onMessage: (message) => {
        if (message.kind === 'trace') traces.push(message);
        else heartbeats.push(message);
      },
    });

    const config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      RABBITMQ_URL: amqpUrl,
      SMTP_URL: `smtp://${mailpit.getHost()}:${mailpit.getMappedPort(1025)}`,
      TICKET_HMAC_SECRET: 'x'.repeat(32),
      NOTIFY_INTERVAL_MS: '3600000',
      LOG_LEVEL: 'fatal',
    });
    app = await createApp(config);
    await app.init();
    db = app.get(EntradasDatabase);
    dispatcher = app.get(NotificationDispatcher);

    broker = await connect(amqpUrl);
    const setupChannel = await broker.createChannel();
    await assertTopology(setupChannel, QUEUE);
    await setupChannel.close();
    publisher = await broker.createConfirmChannel();
  }, 240_000);

  beforeEach(async () => {
    await db.deleteFrom('notifications').execute();
    await db.deleteFrom('tickets').execute();
    await db.deleteFrom('processed_messages').execute();
  });

  afterAll(async () => {
    infoSpy?.mockRestore();
    try {
      await Promise.all([publisher?.close(), broker?.close()]);
    } finally {
      await app?.close();
      await traceConsumer?.close();
      await observer?.close();
      await Promise.all([mailpit?.stop(), rabbit?.stop(), postgres?.stop()]);
    }
  });

  async function publish(envelope: { type: string; messageId: string }): Promise<void> {
    publisher.publish('ticketera', envelope.type, Buffer.from(JSON.stringify(envelope)), {
      persistent: true,
    });
    await publisher.waitForConfirms();
  }

  function summaries(correlationId: string) {
    return traces
      .filter((trace) => trace.correlationId === correlationId)
      .map(({ step, status, detail }) => ({ step, status, detail }));
  }

  async function traced(correlationId: string, count: number) {
    return eventually(
      () => (summaries(correlationId).length >= count ? summaries(correlationId) : undefined),
      `${count} trazas`,
    );
  }

  async function notificationOf(reservationId: string) {
    return db
      .selectFrom('notifications')
      .selectAll()
      .where('reservation_id', '=', reservationId)
      .executeTakeFirst();
  }

  // Las trazas salen en orden por un mismo canal: cuando llegan las de un
  // mensaje posterior, ya habrían llegado las de los anteriores.
  async function flushTraces(): Promise<void> {
    const sentinel = confirmedEnvelope({ userId: randomUUID(), seats: 1 });
    await publish(sentinel);
    await traced(sentinel.correlationId, 2);
  }

  it('emite el latido con la cola de eventos y sin circuito', async () => {
    const beat = await eventually(
      () => heartbeats.find((message) => message.service === 'entradas-avisos' && message.queueDepth !== null),
      'el latido',
    );
    expect(beat).toMatchObject({ health: 'up', breaker: null, queueDepth: expect.any(Number) });
  });

  it('deja entradas, correo en cola y correo enviado, sin repetirlas al reentregar', async () => {
    const userId = randomUUID();
    const envelope = confirmedEnvelope({ userId });
    const { reservationId } = envelope.payload as { reservationId: string };
    await publish(envelope);
    await traced(envelope.correlationId, 2);
    await expect(notificationOf(reservationId)).resolves.toMatchObject({
      user_id: userId,
      correlation_id: envelope.correlationId,
    });

    await dispatcher.runOnce();
    const expected = [
      { step: 'entradas', status: 'ok', detail: '2 entradas emitidas' },
      { step: 'avisos', status: 'started', detail: 'Correo en cola' },
      { step: 'avisos', status: 'ok', detail: 'Correo enviado' },
    ];
    expect(await traced(envelope.correlationId, 3)).toEqual(expected);
    for (const trace of traces.filter((item) => item.correlationId === envelope.correlationId)) {
      expect(trace).toMatchObject({ service: 'entradas-avisos', userId, reservationId });
    }

    await publish(envelope);
    await eventually(() => infoMessages.includes('duplicado ignorado') || undefined, 'el duplicado');
    await dispatcher.runOnce();
    await flushTraces();
    expect(summaries(envelope.correlationId)).toEqual(expected);
  });

  it('sin userId emite la entrada y el correo, y ninguna traza', async () => {
    const envelope = confirmedEnvelope({ seats: 1 });
    const { reservationId } = envelope.payload as { reservationId: string };
    await publish(envelope);
    await eventually(() => notificationOf(reservationId), 'la notificación');

    await dispatcher.runOnce();
    await flushTraces();

    await expect(notificationOf(reservationId)).resolves.toMatchObject({
      status: 'SENT',
      user_id: null,
      correlation_id: envelope.correlationId,
    });
    await expect(
      db.selectFrom('tickets').selectAll().where('reservation_id', '=', reservationId).execute(),
    ).resolves.toHaveLength(1);
    expect(summaries(envelope.correlationId)).toEqual([]);
  });

  it('usa el singular y deja la demo vencida con el correlationId de su sobre', async () => {
    const userId = randomUUID();
    const envelope = confirmedEnvelope({ userId, seats: 1 });
    const { reservationId } = envelope.payload as { reservationId: string };
    await publish(envelope);
    expect((await traced(envelope.correlationId, 2))[0]?.detail).toBe('1 entrada emitida');

    const expired = buildEnvelope({
      type: MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED,
      correlationId: randomUUID(),
      payload: { reservationId, userId },
    });
    await publish(expired);

    expect(await traced(expired.correlationId, 1)).toEqual([
      { step: 'entradas', status: 'failed', detail: 'Entradas vencidas: Demo vencida' },
    ]);
    expect(traces.find((trace) => trace.correlationId === expired.correlationId))
      .toMatchObject({ userId, reservationId });
  });

  it('deja failed si el destinatario no está permitido', async () => {
    const envelope = confirmedEnvelope({ userId: randomUUID(), email: 'alguien@ejemplo.com' });
    await publish(envelope);
    await traced(envelope.correlationId, 2);

    await dispatcher.runOnce();

    expect((await traced(envelope.correlationId, 3))[2])
      .toEqual({ step: 'avisos', status: 'failed', detail: 'No se pudo enviar el correo' });
  });

  it('con SMTP caído deja retry con cada espera y failed al agotar los intentos', async () => {
    await mailpit?.stop();
    mailpit = undefined;
    const envelope = confirmedEnvelope({ userId: randomUUID() });
    await publish(envelope);
    await traced(envelope.correlationId, 2);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await db.updateTable('notifications').set({ next_attempt_at: new Date() })
        .where('status', '=', 'PENDING').execute();
      await dispatcher.runOnce();
    }

    expect((await traced(envelope.correlationId, 7)).slice(2)).toEqual([
      ...[10, 30, 120, 300].map((seconds) => ({
        step: 'avisos',
        status: 'retry',
        detail: `El correo falló. Reintento en ${seconds} s`,
      })),
      { step: 'avisos', status: 'failed', detail: 'No se pudo enviar el correo' },
    ]);
    const details = JSON.stringify(traces.map((trace) => trace.detail));
    expect(details).not.toContain('@');
    expect(details).not.toContain(BUYER_NAME);
  });
});
