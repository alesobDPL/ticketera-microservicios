import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer as createTcpServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import {
  MESSAGE_TYPES,
  PaymentApprovedSchema,
  PaymentRejectedSchema,
  PAYMENTS_CHARGE_DEMO_ROUTING_KEY,
  type DemoFault,
  type Heartbeat,
} from '@ticketera/contracts';
import {
  buildEnvelope,
  createAmqpConnection,
  createTraceConsumer,
  type DemoTelemetry,
} from '@ticketera/messaging';
import { SERVICE_METRICS, type ServiceMetrics } from '@ticketera/observability';
import pino from 'pino';
import { createApp as createPasarelaApp } from '../../pasarela-simulada/src/main';
import { ChargesStore } from '../../pasarela-simulada/src/charges/charges.store';
import { readConfig } from '../src/config';
import { PagosDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { DEMO_TELEMETRY } from '../src/telemetry';

jest.setTimeout(120_000);

const originalEnv = process.env;
const QUEUES = ['pagos.commands', 'pagos.demo', 'pagos.dlq'];

async function freePort(): Promise<number> {
  const server = createTcpServer().listen(0, '127.0.0.1');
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
  timeoutMs = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

describe('Cola de demo de pagos', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let rabbitUrl: string;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let demoConnection: ReturnType<typeof createAmqpConnection>;
  let consumer: ReturnType<typeof createTraceConsumer>;
  let app: NestExpressApplication | undefined;
  let pasarela: NestExpressApplication | undefined;
  let db: PagosDatabase;
  let store: ChargesStore;
  let resultQueue: string;
  const heartbeats: Heartbeat[] = [];
  const logger = pino({ enabled: false });

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
      .start();
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withWaitStrategy(
        Wait.forHttp(
          '/api/health/checks/ready-to-serve-clients',
          15672,
        ).withBasicCredentials('guest', 'guest'),
      )
      .withStartupTimeout(90_000)
      .withExposedPorts(15672, { container: 5672, host: await freePort() })
      .start();
    rabbitUrl = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    broker = await connect(rabbitUrl);
    publisher = await broker.createConfirmChannel();
    await publisher.assertExchange('ticketera', 'topic', { durable: true });
    demoConnection = createAmqpConnection({ url: rabbitUrl, logger });
    await demoConnection.connect({ timeout: 10_000 });
    consumer = createTraceConsumer({
      connection: demoConnection,
      logger,
      onMessage: (message) => {
        if (message.kind === 'heartbeat') heartbeats.push(message);
      },
    });
  }, 240_000);

  beforeEach(async () => {
    // Las colas se borran: cada prueba comprueba que las declara `pagos`.
    for (const queue of QUEUES) await publisher.deleteQueue(queue);
    resultQueue = (await publisher.assertQueue('', { exclusive: true })).queue;
    await publisher.bindQueue(resultQueue, 'ticketera', 'payment.*');
    heartbeats.length = 0;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await pasarela?.close();
    pasarela = undefined;
    if (resultQueue) await publisher.deleteQueue(resultQueue);
    resultQueue = '';
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await consumer?.close();
    await demoConnection?.close();
    await broker?.close();
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  /** Un canal por consulta: preguntar por una cola que no existe lo cierra. */
  async function queueState(queue: string) {
    const channel = await broker.createChannel();
    channel.on('error', () => {});
    try {
      const state = await channel.checkQueue(queue);
      await channel.close();
      return state;
    } catch {
      return undefined;
    }
  }

  const waiting = async (queue: string, count: number) =>
    (await queueState(queue))?.messageCount === count;

  async function start(
    gatewayEnv: Record<string, string> = {},
    overrides: Record<string, string> = {},
  ) {
    jest.replaceProperty(process, 'env', { ...originalEnv, ...gatewayEnv });
    pasarela = await createPasarelaApp({ PORT: 4014, LOG_LEVEL: 'silent' });
    await pasarela.listen(0, '127.0.0.1');
    store = pasarela.get(ChargesStore);
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: rabbitUrl,
        PASARELA_URL: await pasarela.getUrl(),
        PASARELA_TIMEOUT_MS: '10000',
        OUTBOX_RELAY_INTERVAL_MS: '25',
        CHARGE_RETRY_BASE_DELAY_MS: '10',
        PENDING_RECONCILE_ENABLED: 'false',
        LOG_LEVEL: 'silent',
        ...overrides,
      }),
    );
    db = app.get(PagosDatabase);
    await db.deleteFrom('processed_messages').execute();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('refunds').execute();
    await db.deleteFrom('charges').execute();
    await app.init();
    for (const queue of ['pagos.commands', 'pagos.demo']) {
      await eventually(
        async () => (await queueState(queue))?.consumerCount,
        `el consumidor de ${queue}`,
      );
    }
  }

  function charge(demoFault: DemoFault = 'none') {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENTS_CHARGE,
      correlationId: randomUUID(),
      payload: {
        reservationId: randomUUID(),
        userId: randomUUID(),
        amount: 1500,
        demoFault,
      },
    });
  }

  async function publish(
    envelope: object,
    routingKey: string = MESSAGE_TYPES.PAYMENTS_CHARGE,
  ) {
    publisher.publish(
      'ticketera',
      routingKey,
      Buffer.from(JSON.stringify(envelope)),
      { persistent: true },
    );
    await publisher.waitForConfirms();
  }

  const publishDemo = (envelope: object) =>
    publish(envelope, PAYMENTS_CHARGE_DEMO_ROUTING_KEY);

  async function result() {
    const message = await eventually(
      () => publisher.get(resultQueue, { noAck: true }),
      'el resultado publicado',
    );
    if (!message) throw new Error('Resultado ausente');
    return JSON.parse(message.content.toString()) as unknown;
  }

  const approved = async () => PaymentApprovedSchema.parse(await result());
  const rejected = async () => PaymentRejectedSchema.parse(await result());

  it('un cobro normal no espera a los lentos de la cola de demo', async () => {
    await start({
      SLOW_ATTEMPT_DELAY_MS: '1500',
      SLOW_FAILING_ATTEMPTS: '1',
    });
    const slow = [charge('slow'), charge('slow'), charge('slow')];
    for (const command of slow) await publishDemo(command);
    // prefetch 1: uno en curso y los otros dos esperan en la cola.
    await eventually(() => waiting('pagos.demo', 2), 'dos cobros en espera');

    const normal = charge('none');
    await publish(normal);

    expect((await approved()).payload.reservationId).toBe(
      normal.payload.reservationId,
    );
    const later: string[] = [];
    for (let index = 0; index < slow.length; index += 1) {
      later.push((await approved()).payload.reservationId);
    }
    expect(later).toEqual(slow.map((command) => command.payload.reservationId));
  });

  it('el mismo messageId en ambas colas cobra una vez', async () => {
    await start({ SLOW_ATTEMPT_DELAY_MS: '500', SLOW_FAILING_ATTEMPTS: '1' });
    const metrics = app!.get<ServiceMetrics>(SERVICE_METRICS);
    // Lento, para que las dos entregas estén en curso a la vez.
    const command = charge('slow');
    await publish(command);
    await publishDemo(command);
    await approved();

    await eventually(
      async () =>
        /^ticketera_messages_total\{[^}]*outcome="duplicate"[^}]*\} 1$/m.test(
          (await metrics.render()).body,
        ),
      'la entrega duplicada',
    );
    await delay(300);

    expect(store.count()).toBe(1);
    expect(await db.selectFrom('charges').select('status').execute()).toEqual([
      { status: 'APPROVED' },
    ]);
    expect(await db.selectFrom('outbox').select('type').execute()).toEqual([
      { type: MESSAGE_TYPES.PAYMENT_APPROVED },
    ]);
    expect(await publisher.get(resultQueue, { noAck: true })).toBe(false);
    expect((await queueState('pagos.dlq'))?.messageCount).toBe(0);
  });

  it('un cobro con falla no afecta al normal', async () => {
    await start({}, { CIRCUIT_OPEN_MS: '60000' });
    const requests = jest.spyOn(store, 'registerRequest');

    await publishDemo(charge('fail'));
    expect((await rejected()).payload.reason).toBe('gateway_error');
    expect(requests).toHaveBeenCalledTimes(4);

    const normal = charge('none');
    await publish(normal);
    expect((await approved()).payload.reservationId).toBe(
      normal.payload.reservationId,
    );
    expect(requests).toHaveBeenCalledTimes(5);

    await publishDemo(charge('fail'));
    expect((await rejected()).payload.reason).toBe('circuit_open');
    expect(requests).toHaveBeenCalledTimes(5);
  });

  it('un cobro con falla en pagos.commands tampoco abre el circuito normal', async () => {
    await start({}, { CIRCUIT_OPEN_MS: '60000' });
    const requests = jest.spyOn(store, 'registerRequest');

    // Así llega un mensaje reentregado con `demo:redeliver`.
    await publish(charge('fail'));
    expect((await rejected()).payload.reason).toBe('gateway_error');

    await publish(charge('none'));
    await approved();
    expect(requests).toHaveBeenCalledTimes(5);
  });

  it('el latido suma los mensajes en espera de las dos colas', async () => {
    await start({ SLOW_ATTEMPT_DELAY_MS: '3000', SLOW_FAILING_ATTEMPTS: '1' });
    const telemetry = app!.get<DemoTelemetry>(DEMO_TELEMETRY);
    for (let index = 0; index < 2; index += 1) await publish(charge('slow'));
    for (let index = 0; index < 3; index += 1)
      await publishDemo(charge('slow'));
    await eventually(
      async () =>
        (await waiting('pagos.commands', 1)) &&
        (await waiting('pagos.demo', 2)),
      'los cobros en espera',
    );
    heartbeats.length = 0;
    telemetry.beat();

    await eventually(
      () => heartbeats.some((beat) => beat.queueDepth === 3),
      'el latido con la suma',
      2_500,
    );
    for (let index = 0; index < 5; index += 1) await approved();
  });

  it('un mensaje inválido de la cola de demo termina en pagos.dlq', async () => {
    await start();
    await publishDemo({ type: MESSAGE_TYPES.PAYMENTS_CHARGE });
    await eventually(() => waiting('pagos.dlq', 1), 'el mensaje en la DLQ');
  });
});
