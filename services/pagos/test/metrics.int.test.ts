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
  PaymentRejectedSchema,
  type DemoFault,
} from '@ticketera/contracts';
import { assertTopology, buildEnvelope } from '@ticketera/messaging';
import { SERVICE_METRICS, type ServiceMetrics } from '@ticketera/observability';
import { createApp as createPasarelaApp } from '../../pasarela-simulada/src/main';
import { ChargesStore } from '../../pasarela-simulada/src/charges/charges.store';
import { CIRCUIT_BREAKERS } from '../src/app.module';
import type { CircuitLane, CircuitLanes } from '../src/charges/circuit-lanes';
import { readConfig } from '../src/config';
import { PagosDatabase } from '../src/db/database';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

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
): Promise<NonNullable<T>> {
  const deadline = Date.now() + 30_000;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

/** El valor de la serie que tiene todas esas etiquetas. */
function sample(
  body: string,
  name: string,
  labels: Record<string, string>,
): number | undefined {
  const line = body
    .split('\n')
    .find(
      (candidate) =>
        candidate.startsWith(`${name}{`) &&
        Object.entries(labels).every(([key, value]) =>
          candidate.includes(`${key}="${value}"`),
        ),
    );
  return line === undefined ? undefined : Number(line.split(' ').at(-1));
}

describe('Métricas de pagos', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let app: NestExpressApplication | undefined;
  let pasarela: NestExpressApplication | undefined;
  let metrics: ServiceMetrics;
  let resultQueue: string;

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
    broker = await connect(
      `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
    );
    publisher = await broker.createConfirmChannel();
    await assertTopology(publisher, {
      service: 'pagos',
      queue: 'commands',
      bindings: [MESSAGE_TYPES.PAYMENTS_CHARGE],
      prefetch: 1,
    });
  }, 240_000);

  beforeEach(async () => {
    await publisher.purgeQueue('pagos.commands');
    resultQueue = (await publisher.assertQueue('', { exclusive: true })).queue;
    await publisher.bindQueue(resultQueue, 'ticketera', 'payment.*');
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await pasarela?.close();
    pasarela = undefined;
    if (resultQueue) await publisher.deleteQueue(resultQueue);
    resultQueue = '';
  });

  afterAll(async () => {
    await broker?.close();
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  async function start(overrides: Record<string, string> = {}) {
    pasarela = await createPasarelaApp({ PORT: 4015, LOG_LEVEL: 'silent' });
    await pasarela.listen(0, '127.0.0.1');
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
        PASARELA_URL: await pasarela.getUrl(),
        OUTBOX_RELAY_INTERVAL_MS: '25',
        CHARGE_RETRY_BASE_DELAY_MS: '10',
        PENDING_RECONCILE_ENABLED: 'false',
        LOG_LEVEL: 'silent',
        ...overrides,
      }),
    );
    const db = app.get(PagosDatabase);
    await db.deleteFrom('processed_messages').execute();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('refunds').execute();
    await db.deleteFrom('charges').execute();
    await app.init();
    await eventually(
      async () => (await publisher.checkQueue('pagos.commands')).consumerCount,
      'el consumidor',
    );
    metrics = app.get<ServiceMetrics>(SERVICE_METRICS);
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

  async function publish(envelope: object) {
    publisher.publish(
      'ticketera',
      MESSAGE_TYPES.PAYMENTS_CHARGE,
      Buffer.from(JSON.stringify(envelope)),
      { persistent: true },
    );
    await publisher.waitForConfirms();
  }

  async function result() {
    const message = await eventually(
      () => publisher.get(resultQueue, { noAck: true }),
      'el resultado publicado',
    );
    if (!message) throw new Error('Resultado ausente');
    return JSON.parse(message.content.toString()) as unknown;
  }

  const messages = async (outcome: string) =>
    sample((await metrics.render()).body, 'ticketera_messages_total', {
      service: 'pagos',
      queue: 'pagos.commands',
      type: MESSAGE_TYPES.PAYMENTS_CHARGE,
      outcome,
    });

  async function circuit(lane: CircuitLane) {
    const { body } = await metrics.render();
    return Object.fromEntries(
      ['closed', 'open', 'half_open'].map((state) => [
        state,
        sample(body, 'ticketera_circuit_state', {
          service: 'pagos',
          lane,
          state,
        }),
      ]),
    );
  }

  it('mide los pedidos HTTP, sin los de salud, y no expone /metrics en la API', async () => {
    await start();
    await app!.listen(0, '127.0.0.1');
    const url = await app!.getUrl();

    expect((await fetch(new URL('/health/live', url))).status).toBe(200);
    expect((await fetch(new URL('/metrics', url))).status).toBe(404);
    expect((await fetch(new URL('/no-existe/123', url))).status).toBe(404);

    const counted = () =>
      metrics.render().then(({ body }) =>
        sample(body, 'http_request_duration_seconds_count', {
          service: 'pagos',
          status_code: '404',
        }),
      );
    await eventually(
      async () => (await counted()) === 2,
      'los dos pedidos medidos',
    );
    const { body } = await metrics.render();
    expect(await counted()).toBe(2);
    // La etiqueta es un patrón: la URL pedida nunca aparece.
    expect(body).not.toContain('/no-existe');
    expect(body).not.toContain('/health/');
  });

  it('cuenta los mensajes procesados y los duplicados', async () => {
    await start();
    const command = charge('none');
    await publish(command);
    await result();
    await eventually(
      async () => (await messages('processed')) === 1,
      'el mensaje procesado',
    );

    await publish(command);
    await eventually(
      async () => (await messages('duplicate')) === 1,
      'el mensaje duplicado',
    );
    expect(await messages('processed')).toBe(1);
  });

  it('muestra cada vía cerrada, abierta y semiabierta sin gastar la prueba', async () => {
    await start({ CIRCUIT_OPEN_MS: '5000' });
    const { demo } = app!.get<CircuitLanes>(CIRCUIT_BREAKERS);
    const requests = jest.spyOn(pasarela!.get(ChargesStore), 'registerRequest');
    const closed = { closed: 1, open: 0, half_open: 0 };
    expect(await circuit('normal')).toEqual(closed);
    expect(await circuit('demo')).toEqual(closed);
    const { body } = await metrics.render();
    expect(body.match(/^ticketera_circuit_state\{/gm)).toHaveLength(6);

    await publish(charge('fail'));
    expect(PaymentRejectedSchema.parse(await result()).payload.reason).toBe(
      'gateway_error',
    );
    expect(await circuit('demo')).toEqual({ closed: 0, open: 1, half_open: 0 });
    expect(await circuit('normal')).toEqual(closed);

    await eventually(
      async () => (await circuit('demo')).half_open === 1,
      'el circuito semiabierto',
    );
    expect(await circuit('demo')).toEqual({ closed: 0, open: 0, half_open: 1 });
    expect(await circuit('normal')).toEqual(closed);
    expect(requests).toHaveBeenCalledTimes(4);
    expect(demo.state()).toBe('open');
  });

  it('solo el circuito de demo se cierra solo', async () => {
    await start({ CIRCUIT_OPEN_MS: '100', CIRCUIT_DEMO_RESET_MS: '500' });
    const lanes = app!.get<CircuitLanes>(CIRCUIT_BREAKERS);
    for (let failure = 0; failure < 4; failure += 1) {
      lanes.normal.recordFailure();
      lanes.demo.recordFailure();
    }

    await eventually(
      async () => (await circuit('demo')).closed === 1,
      'el cierre del circuito de demo',
    );
    expect(await circuit('normal')).toEqual({
      closed: 0,
      open: 0,
      half_open: 1,
    });
  });
});
