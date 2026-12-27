import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { Heartbeat, Trace } from '@ticketera/contracts';
import { connect } from 'amqplib';
import { GenericContainer, getContainerRuntimeClient, type StartedTestContainer, Wait } from 'testcontainers';
import pino from 'pino';
import {
  createAmqpConnection, createDemoTelemetry, createTraceConsumer,
  DEMO_TRACES_EXCHANGE, type DemoTelemetry, type HeartbeatReading,
} from '../src';

jest.setTimeout(120_000);

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Puerto de prueba no disponible');
    return address.port;
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  }
}

async function eventually<T>(read: () => T | Promise<T>, description: string): Promise<NonNullable<T>> {
  const deadline = Date.now() + 10_000;
  do {
    const result = await read();
    if (result) return result;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

describe('Telemetría demo', () => {
  let rabbit: StartedTestContainer;
  let connection: ReturnType<typeof createAmqpConnection>;
  let url: string;
  const logger = pino({ enabled: false });
  const consumers: { close(): Promise<void> }[] = [];
  const telemetries: DemoTelemetry[] = [];

  beforeAll(async () => {
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withWaitStrategy(Wait.forHttp('/api/health/checks/ready-to-serve-clients', 15672)
        .withBasicCredentials('guest', 'guest'))
      .withStartupTimeout(90_000)
      .withAutoRemove(false)
      .withExposedPorts(15672, { container: 5672, host: await freePort() }).start();
    url = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    connection = createAmqpConnection({ url, logger });
    await connection.connect({ timeout: 5_000 });
  }, 240_000);

  afterEach(async () => {
    await Promise.all(consumers.splice(0).map((consumer) => consumer.close()));
    await Promise.all(telemetries.splice(0).map((telemetry) => telemetry.stop()));
  });

  afterAll(async () => {
    await connection?.close();
    await rabbit?.stop();
  });

  function trackConsumer<T extends { close(): Promise<void> }>(consumer: T): T {
    consumers.push(consumer);
    return consumer;
  }

  function trackTelemetry(telemetry: DemoTelemetry): DemoTelemetry {
    telemetries.push(telemetry);
    return telemetry;
  }

  function makeTelemetry(overrides: {
    heartbeat?: { intervalMs?: number; queue?: string; read(): Promise<HeartbeatReading> };
  } = {}): DemoTelemetry {
    return trackTelemetry(createDemoTelemetry({
      connection,
      service: 'reservas',
      instanceId: `instancia-${randomUUID()}`,
      logger,
      heartbeat: { read: () => Promise.resolve({ health: 'up', breaker: 'closed' }), ...overrides.heartbeat },
    }));
  }

  function makeConsumer(): { close(): Promise<void>; received: (Trace | Heartbeat)[] } {
    const received: (Trace | Heartbeat)[] = [];
    const consumer = trackConsumer(createTraceConsumer({
      connection, logger, onMessage: (message) => received.push(message),
    }));
    return { close: consumer.close.bind(consumer), received };
  }

  it('una traza y un latido llegan a dos consumidores simultáneos', async () => {
    const consumerA = makeConsumer();
    const consumerB = makeConsumer();
    await delay(300); // da tiempo a que ambas colas exclusivas se liguen al exchange.

    const telemetry = makeTelemetry();
    const traceInput = {
      correlationId: randomUUID(), userId: randomUUID(),
      step: 'reservas' as const, status: 'ok' as const, detail: 'traza de prueba',
    };
    telemetry.trace(traceInput);
    telemetry.beat();

    await eventually(() => consumerA.received.length >= 2, 'los dos mensajes en el consumidor A');
    await eventually(() => consumerB.received.length >= 2, 'los dos mensajes en el consumidor B');

    for (const received of [consumerA.received, consumerB.received]) {
      expect(received).toContainEqual(expect.objectContaining({
        kind: 'trace', correlationId: traceInput.correlationId, detail: 'traza de prueba',
      }));
      expect(received).toContainEqual(expect.objectContaining({ kind: 'heartbeat', health: 'up' }));
    }
  });

  it('un cuerpo inválido se ignora y el siguiente mensaje válido sí llega', async () => {
    const consumer = makeConsumer();
    await delay(300);

    const broker = await connect(url);
    try {
      const channel = await broker.createChannel();
      await channel.assertExchange(DEMO_TRACES_EXCHANGE, 'topic', { durable: false });
      channel.publish(DEMO_TRACES_EXCHANGE, 'trace.reservas', Buffer.from('esto no es JSON válido'));
      await delay(200);
      expect(consumer.received).toHaveLength(0);
    } finally {
      await broker.close();
    }

    const telemetry = makeTelemetry();
    const correlationId = randomUUID();
    telemetry.trace({
      correlationId, userId: randomUUID(),
      step: 'pagos', status: 'ok', detail: 'mensaje válido tras uno inválido',
    });

    await eventually(() => consumer.received.some((message) => message.kind === 'trace'
      && message.correlationId === correlationId), 'el mensaje válido posterior al inválido');
    expect(consumer.received).toHaveLength(1);
  });

  it('si onMessage lanza con un mensaje, el siguiente llega igual y la conexión no se cae', async () => {
    const dedicated = createAmqpConnection({ url, logger });
    await dedicated.connect({ timeout: 5_000 });
    const onDisconnect = jest.fn();
    dedicated.on('disconnect', onDisconnect);
    const warn = jest.fn();
    const received: (Trace | Heartbeat)[] = [];
    let calls = 0;
    const consumer = createTraceConsumer({
      connection: dedicated,
      logger: { warn, debug: jest.fn() },
      onMessage: (message) => {
        calls += 1;
        if (calls === 1) throw new Error('fallo del manejador');
        received.push(message);
      },
    });
    try {
      await delay(300);
      const telemetry = makeTelemetry();
      const base = { userId: randomUUID(), step: 'reservas' as const, status: 'ok' as const };

      telemetry.trace({ ...base, correlationId: randomUUID(), detail: 'primero' });
      await eventually(() => calls === 1, 'la entrega del primer mensaje');
      await delay(500);
      expect(onDisconnect).not.toHaveBeenCalled();

      const secondId = randomUUID();
      telemetry.trace({ ...base, correlationId: secondId, detail: 'segundo' });
      await eventually(() => received.length === 1, 'la entrega del segundo mensaje');
      expect(received[0]).toEqual(expect.objectContaining({ correlationId: secondId }));
      expect(onDisconnect).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      await consumer.close();
      await dedicated.close();
    }
  });

  it('queueDepth es null si la cola no existe y pasa a 3 tras crear una cola con 3 mensajes', async () => {
    const queueName = `demo.sonda.${randomUUID()}`;
    const consumer = makeConsumer();
    await delay(300);

    const telemetry = makeTelemetry({ heartbeat: {
      queue: queueName, read: () => Promise.resolve({ health: 'up', breaker: 'closed' }),
    } });

    const firstHeartbeat = await eventually(() => {
      telemetry.beat();
      return consumer.received.find((message): message is Heartbeat => message.kind === 'heartbeat');
    }, 'el primer latido con la cola inexistente');
    expect(firstHeartbeat.queueDepth).toBeNull();

    const broker = await connect(url);
    try {
      const channel = await broker.createConfirmChannel();
      await channel.assertQueue(queueName, { durable: true, autoDelete: true });
      await channel.sendToQueue(queueName, Buffer.from('m1'));
      await channel.sendToQueue(queueName, Buffer.from('m2'));
      await channel.sendToQueue(queueName, Buffer.from('m3'));
      await channel.waitForConfirms();
    } finally {
      await broker.close();
    }

    const withDepth = await eventually(() => {
      telemetry.beat();
      return consumer.received.filter((message): message is Heartbeat => message.kind === 'heartbeat')
        .find((message) => message.queueDepth === 3);
    }, 'el latido con la cola de 3 mensajes');
    expect(withDepth.queueDepth).toBe(3);
  });

  it('al detener y reiniciar el broker, el consumidor se reconecta y no recibe trazas emitidas durante la caída', async () => {
    const consumer = makeConsumer();
    await delay(300);
    const telemetry = makeTelemetry();

    const { container } = await getContainerRuntimeClient();
    const broker = container.getById(rabbit.getId());
    const disconnected = once(connection, 'disconnect');
    const duringOutageId = randomUUID();
    try {
      await container.stop(broker, { timeout: 10_000 });
      await disconnected;

      expect(() => telemetry.trace({
        correlationId: duringOutageId, userId: randomUUID(),
        step: 'reservas', status: 'failed', detail: 'emitido durante la caída',
      })).not.toThrow();
    } finally {
      await Promise.all([
        // Cubre la reconexión con esperas de hasta 30 s más el arranque del broker.
        connection.connect({ timeout: 180_000 }),
        container.start(broker),
      ]);
    }

    await delay(500);
    const afterRestartId = randomUUID();
    await eventually(() => {
      telemetry.trace({
        correlationId: afterRestartId, userId: randomUUID(),
        step: 'reservas', status: 'ok', detail: 'emitido tras el reinicio',
      });
      return consumer.received.some((message) => message.kind === 'trace' && message.correlationId === afterRestartId);
    }, 'la traza emitida tras el reinicio del broker');

    expect(consumer.received.some((message) => message.kind === 'trace'
      && message.correlationId === duringOutageId)).toBe(false);
    // Reiniciar el broker suma su arranque y esperas de reconexión de hasta 30 s.
  }, 300_000);

  it('trace() no falla aunque no haya ningún consumidor presente', () => {
    const telemetry = makeTelemetry();
    expect(() => telemetry.trace({
      correlationId: randomUUID(), userId: randomUUID(),
      step: 'reservas', status: 'ok', detail: 'sin consumidores',
    })).not.toThrow();
  });

  // Va al final: cierra desde el broker todas las conexiones, incluida la compartida.
  it('el broker declara la cola del consumidor con x-max-length 1000, también tras reconectar', async () => {
    async function traceQueue(previous?: string): Promise<string | undefined> {
      const { output } = await rabbit.exec([
        'rabbitmqctl', '--quiet', '--formatter', 'json', 'list_queues', 'name', 'arguments',
      ]);
      return output.split('\n').find((line) => line.includes('amq.gen-')
        && /x-max-length\D+1000\b/.test(line) && !(previous && line.includes(previous)))
        ?.match(/amq\.gen-[\w-]+/)?.[0];
    }

    makeConsumer();
    const first = await eventually(() => traceQueue(), 'la cola con límite');

    const disconnected = once(connection, 'disconnect');
    await rabbit.exec(['rabbitmqctl', 'close_all_connections', 'prueba de reconexión']);
    await disconnected;

    await eventually(() => traceQueue(first), 'la cola con límite tras reconectar');
  });
});
