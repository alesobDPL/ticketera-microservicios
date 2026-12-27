import { randomUUID } from 'node:crypto';
import {
  Agent,
  createServer,
  request as httpRequest,
  type ClientRequest,
  type IncomingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import {
  createServer as createTcpServer,
  type AddressInfo,
  type Socket,
} from 'node:net';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RabbitMQContainer,
  type StartedRabbitMQContainer,
} from '@testcontainers/rabbitmq';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import {
  DemoStreamEventSchema,
  IDEMPOTENCY_KEY_HEADER,
  SESSION_COOKIE,
  type DemoState,
  type DemoStreamEvent,
  type DemoTrace,
} from '@ticketera/contracts';
import {
  createAmqpConnection,
  createDemoTelemetry,
  type DemoTelemetry,
} from '@ticketera/messaging';
import type { PinoLogger } from 'nestjs-pino';
import pino from 'pino';
import request from 'supertest';
import { readConfig } from '../src/config';
import type { DemoFaultReader } from '../src/demo/demo-fault.reader';
import { DemoTracesRuntime } from '../src/demo/demo-traces.runtime';
import type { PostgresIndicator } from '../src/health/postgres.indicator';
import type { RedisIndicator } from '../src/health/redis.indicator';
import { createApp } from '../src/main';

jest.setTimeout(60_000);

const secret = 'clave-exclusiva-de-pruebas-del-stream-demo';
const reservationId = randomUUID();

function buyer(expiresIn = 3600) {
  const id = randomUUID();
  const token = new JwtService({ secret }).sign(
    { sub: id, type: 'guest' },
    { expiresIn },
  );
  return { id, cookie: `${SESSION_COOKIE}=${token}` };
}

async function eventually<T>(
  read: () => T | Promise<T>,
  description: string,
  timeoutMs = 15_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await read();
    if (result) return result;
    await delay(20);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

interface Stream {
  status: number;
  headers: IncomingHttpHeaders;
  events: DemoStreamEvent[];
  raw(): string;
  body(): string;
  ended(): boolean;
  close(): void;
}

const openRequests: ClientRequest[] = [];

function openStream(
  url: string,
  cookie: string,
  agent: Agent | false = false,
  headers: Record<string, string> = {},
): Promise<Stream> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      `${url}/demo/stream`,
      { headers: { Cookie: cookie, ...headers }, agent },
      (res) => {
        let raw = '';
        let pending = '';
        let ended = false;
        const events: DemoStreamEvent[] = [];
        const stream: Stream = {
          status: res.statusCode!,
          headers: res.headers,
          events,
          raw: () => raw,
          body: () => raw,
          ended: () => ended,
          close: () => req.destroy(),
        };
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          raw += chunk;
          if (res.statusCode !== 200) return;
          pending += chunk;
          const blocks = pending.split('\n\n');
          pending = blocks.pop()!;
          for (const block of blocks) {
            const data = block
              .split('\n')
              .filter((line) => line.startsWith('data: '))
              .map((line) => line.slice('data: '.length))
              .join('\n');
            if (data)
              events.push(DemoStreamEventSchema.parse(JSON.parse(data)));
          }
        });
        res.on('end', () => {
          ended = true;
        });
        res.on('error', () => undefined);
        if (res.statusCode === 200) return resolve(stream);
        res.on('end', () => resolve(stream));
      },
    );
    req.on('error', reject);
    openRequests.push(req);
    req.end();
  });
}

const states = (stream: Stream): DemoState[] =>
  stream.events.flatMap((event) =>
    event.type === 'state' ? [event.state] : [],
  );
const traces = (stream: Stream): DemoTrace[] =>
  stream.events.flatMap((event) =>
    event.type === 'trace' ? [event.trace] : [],
  );
const faults = (stream: Stream) =>
  stream.events.flatMap((event) =>
    event.type === 'fault' ? [event.fault] : [],
  );
const serviceHealth = (state: DemoState | undefined, service: string) =>
  state?.services.find((row) => row.service === service)?.health;

describe('stream de la consola demo', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;
  let app: INestApplication | undefined;
  let url: string;
  let publisher: ReturnType<typeof createAmqpConnection> | undefined;
  let telemetry: DemoTelemetry | undefined;
  let environment: Record<string, string>;

  async function startApp(overrides: Record<string, string | undefined> = {}) {
    const instance = await createApp(
      readConfig({ ...environment, ...overrides }),
    );
    await instance.listen(0, '127.0.0.1');
    const { port } = instance.getHttpServer().address() as AddressInfo;
    return { instance, url: `http://127.0.0.1:${port}` };
  }

  async function rabbitConnections(): Promise<number> {
    const result = await rabbit!.exec([
      'rabbitmqctl',
      '-q',
      'list_connections',
      '--no-table-headers',
      'pid',
    ]);
    return result.stdout.split('\n').filter((line) => line.startsWith('<'))
      .length;
  }

  async function timeClose(instance: INestApplication): Promise<number> {
    const start = Date.now();
    await instance.close();
    return Date.now() - start;
  }

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      req.resume().on('end', () => {
        res.writeHead(202, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            reservation: {
              id: reservationId,
              eventId: randomUUID(),
              status: 'PAYMENT_PENDING',
              seats: [{ seatId: 'A1', label: 'A1' }],
              totalClp: 18000,
              expiresAt: '2028-01-01T20:10:00-03:00',
              statusReason: null,
              paymentRejectionReason: null,
              refundStatus: null,
              confirmedAt: null,
              secondsLeft: 600,
            },
          }),
        );
      });
    });
    const server = upstream;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const upstreamUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('gateway_db')
      .start();
    redis = await new RedisContainer('redis:7-alpine').start();
    rabbit = await new RabbitMQContainer('rabbitmq:4-management-alpine')
      .withStartupTimeout(150_000)
      .start();
    environment = {
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: redis.getConnectionUrl(),
      RABBITMQ_URL: rabbit.getAmqpUrl(),
      EVENTOS_URL: upstreamUrl,
      RESERVAS_URL: upstreamUrl,
      ENTRADAS_AVISOS_URL: upstreamUrl,
      JWT_SECRET: secret,
      LOG_LEVEL: 'silent',
    };
    ({ instance: app, url } = await startApp());

    const logger = pino({ enabled: false });
    publisher = createAmqpConnection({ url: rabbit.getAmqpUrl(), logger });
    await publisher.connect({ timeout: 10_000 });
    telemetry = createDemoTelemetry({
      connection: publisher,
      service: 'pagos',
      instanceId: 'pagos-prueba',
      logger,
      heartbeat: {
        intervalMs: 300,
        read: () => Promise.resolve({ health: 'up', breaker: 'closed' }),
      },
    });
    telemetry.start();
  }, 300_000);

  afterEach(() => {
    for (const req of openRequests.splice(0)) req.destroy();
  });

  afterAll(async () => {
    try {
      await telemetry?.stop();
      await publisher?.close();
      await app?.close();
      if (upstream?.listening) {
        const server = upstream;
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      }
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop(), rabbit?.stop()]);
    }
  }, 60_000);

  it('abre con cabeceras SSE y envía state y fault sin nombre de evento', async () => {
    const user = buyer();
    const stream = await openStream(url, user.cookie);
    expect(stream.status).toBe(200);
    expect(stream.headers['content-type']).toContain('text/event-stream');
    expect(stream.headers['cache-control']).toContain('no-cache');
    expect(stream.headers['cache-control']).toContain('no-transform');

    await eventually(
      () => states(stream).length > 0 && faults(stream).length > 0,
      'state y fault iniciales',
    );
    expect(faults(stream)).toEqual([{ mode: 'none', secondsLeft: 0 }]);
    expect(states(stream)[0].services.map((row) => row.service)).toContain(
      'gateway',
    );
    // El state se repite y la salud propia llega sin retrasar el primero.
    await eventually(
      () =>
        states(stream).length > 1 &&
        serviceHealth(states(stream).at(-1), 'gateway') === 'up',
      'salud propia de gateway',
    );
    expect(stream.raw()).not.toMatch(/^event:/m);
  });

  it('entrega una traza a su usuario en menos de 1 s, en vivo y entre las recientes, y a nadie más', async () => {
    const a = buyer();
    const b = buyer();
    const streamA = await openStream(url, a.cookie);
    const streamB = await openStream(url, b.cookie);
    // Un latido recibido confirma que la cola del consumidor ya está enlazada.
    await eventually(
      () => serviceHealth(states(streamA).at(-1), 'pagos') === 'up',
      'latido de pagos',
    );
    expect(states(streamA).at(-1)!.rabbitmq.health).toBe('up');

    const correlationId = randomUUID();
    const sentAt = Date.now();
    telemetry!.trace({
      correlationId,
      userId: a.id,
      step: 'pagos',
      status: 'ok',
      detail: 'Cobro aprobado',
    });
    const received = await eventually(
      () => traces(streamA)[0],
      'la traza en el stream de A',
    );
    expect(Date.now() - sentAt).toBeLessThan(1_000);
    expect(received).toMatchObject({ correlationId, userId: a.id });

    const againA = await openStream(url, a.cookie);
    const againB = await openStream(url, b.cookie);
    await eventually(() => traces(againA)[0], 'la traza reciente de A');
    expect(traces(againA)).toEqual([received]);
    await eventually(() => faults(againB)[0], 'el inicio de B');
    await delay(200);
    expect(traces(streamB)).toEqual([]);
    expect(traces(againB)).toEqual([]);
  });

  it('avisa la falla a los streams de su usuario y no a los de otro', async () => {
    const a = buyer();
    const b = buyer();
    const streamA = await openStream(url, a.cookie);
    const streamB = await openStream(url, b.cookie);
    await eventually(
      () => faults(streamA).length === 1 && faults(streamB).length === 1,
      'fault inicial',
    );
    await request(url)
      .post('/demo/faults')
      .set('Cookie', a.cookie)
      .send({ mode: 'fail', userId: b.id })
      .expect(200);
    await eventually(() => faults(streamA).length === 2, 'fault nuevo');
    expect(faults(streamA)[1]).toEqual({ mode: 'fail', secondsLeft: 120 });

    const againA = await openStream(url, a.cookie);
    await eventually(() => faults(againA)[0], 'fault inicial con falla activa');
    expect(faults(againA)[0].mode).toBe('fail');
    expect(faults(againA)[0].secondsLeft).toBeGreaterThan(100);
    await delay(200);
    expect(faults(streamB)).toEqual([{ mode: 'none', secondsLeft: 0 }]);
  });

  it('rechaza el cuarto stream con 429 y libera el cupo si el cliente corta', async () => {
    const user = buyer();
    const streams = [];
    for (let i = 0; i < 3; i++)
      streams.push(await openStream(url, user.cookie));
    const fourth = await openStream(url, user.cookie);
    expect(fourth.status).toBe(429);
    expect(fourth.headers['content-type']).toContain('application/json');
    expect(JSON.parse(fourth.body())).toMatchObject({
      error: { code: 'demo_stream_limit' },
    });
    expect((await openStream(url, buyer().cookie)).status).toBe(200);

    streams[0].close();
    await eventually(
      async () => (await openStream(url, user.cookie)).status === 200,
      'el cupo liberado',
    );
  });

  it('no deja cupos tomados por clientes que se van antes de recibir nada', async () => {
    const user = buyer();
    for (let i = 0; i < 12; i++) {
      const req = httpRequest(`${url}/demo/stream`, {
        headers: { Cookie: user.cookie },
        agent: false,
      });
      req.on('error', () => undefined);
      await new Promise<void>((resolve) => req.end(resolve));
      await delay(i % 4);
      req.destroy();
    }
    await delay(500);
    for (let i = 0; i < 3; i++)
      expect((await openStream(url, user.cookie)).status).toBe(200);
  });

  it('rechaza con 429 el stream que pasa el tope de la IP, aunque sean usuarios distintos', async () => {
    const limited = await startApp({ DEMO_STREAMS_PER_IP: '2' });
    try {
      const first = await openStream(limited.url, buyer().cookie);
      expect(first.status).toBe(200);
      expect((await openStream(limited.url, buyer().cookie)).status).toBe(200);
      // Sin TRUST_PROXY la cabecera no sirve para saltarse el tope.
      const third = await openStream(limited.url, buyer().cookie, false, {
        'X-Forwarded-For': '203.0.113.9',
      });
      expect(third.status).toBe(429);
      expect(third.headers['content-type']).toContain('application/json');
      expect(JSON.parse(third.body())).toMatchObject({
        error: { code: 'demo_stream_limit' },
      });
      first.close();
      await eventually(
        async () =>
          (await openStream(limited.url, buyer().cookie)).status === 200,
        'el cupo de la IP liberado',
      );
    } finally {
      await limited.instance.close();
    }
  });

  it('con TRUST_PROXY cuenta el tope por la IP que informa el proxy', async () => {
    const limited = await startApp({
      DEMO_STREAMS_PER_IP: '1',
      TRUST_PROXY: 'true',
    });
    const from = (ip: string) =>
      openStream(limited.url, buyer().cookie, false, { 'X-Forwarded-For': ip });
    try {
      expect((await from('203.0.113.1')).status).toBe(200);
      expect((await from('203.0.113.2')).status).toBe(200);
      expect((await from('203.0.113.1')).status).toBe(429);
    } finally {
      await limited.instance.close();
    }
  });

  it('rechaza con 503 el stream que pasa el tope global', async () => {
    const limited = await startApp({ DEMO_STREAMS_MAX: '2' });
    try {
      const first = await openStream(limited.url, buyer().cookie);
      expect((await openStream(limited.url, buyer().cookie)).status).toBe(200);
      const third = await openStream(limited.url, buyer().cookie);
      expect(third.status).toBe(503);
      expect(third.headers['content-type']).toContain('application/json');
      expect(JSON.parse(third.body())).toMatchObject({
        error: { code: 'demo_unavailable' },
      });
      first.close();
      await eventually(
        async () =>
          (await openStream(limited.url, buyer().cookie)).status === 200,
        'el cupo global liberado',
      );
    } finally {
      await limited.instance.close();
    }
  });

  it('cierra el stream al cumplir su vida máxima y al reconectar recupera las trazas', async () => {
    const short = await startApp({ DEMO_STREAM_MAX_AGE_SECONDS: '3' });
    try {
      const user = buyer();
      const openedAt = Date.now();
      const stream = await openStream(short.url, user.cookie);
      await eventually(
        () => serviceHealth(states(stream).at(-1), 'pagos') === 'up',
        'latido de pagos',
      );
      telemetry!.trace({
        correlationId: randomUUID(),
        userId: user.id,
        step: 'pagos',
        status: 'ok',
        detail: 'Cobro aprobado',
      });
      const received = await eventually(() => traces(stream)[0], 'la traza');

      await eventually(() => stream.ended(), 'el cierre por edad', 6_000);
      // A la edad se le resta como mucho un 10 %.
      expect(Date.now() - openedAt).toBeGreaterThanOrEqual(2_700);

      const again = await openStream(short.url, user.cookie);
      expect(again.status).toBe(200);
      await eventually(() => traces(again)[0], 'la traza reciente');
      expect(traces(again)).toEqual([received]);
    } finally {
      await short.instance.close();
    }
  });

  it('con la sesión vencida, la reconexión tras la vida máxima da 401', async () => {
    const short = await startApp({ DEMO_STREAM_MAX_AGE_SECONDS: '3' });
    try {
      const user = buyer(2);
      const stream = await openStream(short.url, user.cookie);
      expect(stream.status).toBe(200);
      await eventually(() => stream.ended(), 'el cierre por edad', 6_000);
      expect((await openStream(short.url, user.cookie)).status).toBe(401);
    } finally {
      await short.instance.close();
    }
  });

  it('corta la respuesta que no termina de vaciarse tras la vida máxima', async () => {
    const runtime = new DemoTracesRuntime(
      readConfig({
        ...environment,
        RABBITMQ_URL: undefined,
        DEMO_STREAM_MAX_AGE_SECONDS: '1',
      }),
      {
        state: () => Promise.resolve({ mode: 'none', secondsLeft: 0 }),
      } as unknown as DemoFaultReader,
      {
        check: () => Promise.resolve({ postgres: { status: 'up' } }),
      } as unknown as PostgresIndicator,
      {
        check: () => Promise.resolve({ redis: { status: 'up' } }),
      } as unknown as RedisIndicator,
      { warn: () => undefined } as unknown as PinoLogger,
    );
    // Nadie lee esta respuesta: nunca termina por sí sola.
    const response = new PassThrough();
    let completed = false;
    runtime
      .stream(
        { userId: randomUUID(), ip: '10.0.0.1' },
        response as unknown as ServerResponse,
      )
      .subscribe({ complete: () => (completed = true) });
    await eventually(() => completed, 'el fin por edad', 3_000);
    await eventually(() => response.destroyed, 'el corte', 3_000);
  });

  it('cierra con un stream abierto y conexión persistente sin dejar conexiones AMQP', async () => {
    const before = await eventually(rabbitConnections, 'conexiones previas');
    const second = await startApp();
    await eventually(
      async () => (await rabbitConnections()) === before + 1,
      'la conexión de la segunda instancia',
    );
    const agent = new Agent({ keepAlive: true });
    try {
      const stream = await openStream(second.url, buyer().cookie, agent);
      await eventually(() => states(stream)[0], 'el primer state');
      expect(await timeClose(second.instance)).toBeLessThan(4_000);
      await eventually(() => stream.ended(), 'el fin del stream');
    } finally {
      agent.destroy();
    }
    await eventually(
      async () => (await rabbitConnections()) === before,
      'el cierre de la conexión AMQP',
    );
  });

  it('sin RABBITMQ_URL informa rabbitmq caído y sigue sano', async () => {
    const without = await startApp({ RABBITMQ_URL: undefined });
    const agent = new Agent({ keepAlive: true });
    try {
      await request(without.url).get('/health/ready').expect(200);
      const stream = await openStream(without.url, buyer().cookie, agent);
      await eventually(() => states(stream)[0], 'el primer state');
      expect(states(stream)[0].rabbitmq).toEqual({
        health: 'down',
        queueDepth: null,
      });
      expect(serviceHealth(states(stream)[0], 'pagos')).toBe('unknown');
      expect(await timeClose(without.instance)).toBeLessThan(4_000);
    } finally {
      agent.destroy();
    }
  });

  it('cierra en menos de 5 s si el broker acepta la conexión y no responde', async () => {
    const sockets = new Set<Socket>();
    const silent = createTcpServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      // Hay que leer el socket para enterarse de que el cliente lo cerró.
      socket.resume();
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) =>
      silent.listen(0, '127.0.0.1', resolve),
    );
    const { port } = silent.address() as AddressInfo;
    try {
      const hung = await startApp({
        RABBITMQ_URL: `amqp://127.0.0.1:${port}`,
      });
      await eventually(() => sockets.size > 0, 'el intento de conexión');
      expect(await timeClose(hung.instance)).toBeLessThan(5_000);
      await eventually(() => sockets.size === 0, 'sin sockets abiertos', 2_000);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });

  it('con RabbitMQ detenido mantiene el stream, sigue sano, acepta compras y cierra a tiempo', async () => {
    const user = buyer();
    const agent = new Agent({ keepAlive: true });
    try {
      const stream = await openStream(url, user.cookie, agent);
      await eventually(
        () => serviceHealth(states(stream).at(-1), 'pagos') === 'up',
        'latido de pagos',
      );
      await telemetry!.stop();
      await publisher!.close();
      telemetry = undefined;
      publisher = undefined;
      await rabbit!.stop();
      rabbit = undefined;

      await eventually(
        () => states(stream).at(-1)!.rabbitmq.health === 'down',
        'rabbitmq caído',
      );
      const down = states(stream).at(-1)!;
      expect(down.rabbitmq.queueDepth).toBeNull();
      expect(serviceHealth(down, 'pagos')).toBe('unknown');
      const seen = states(stream).length;
      await eventually(
        () => states(stream).length > seen,
        'el stream sigue abierto',
      );
      expect(stream.ended()).toBe(false);

      await request(url).get('/health/ready').expect(200);
      await request(url)
        .post(`/reservations/${reservationId}/pay`)
        .set('Cookie', user.cookie)
        .set(IDEMPOTENCY_KEY_HEADER, randomUUID())
        .expect(202);

      const closing = app!;
      app = undefined;
      expect(await timeClose(closing)).toBeLessThan(4_000);
      await eventually(() => stream.ended(), 'el fin del stream');
    } finally {
      agent.destroy();
    }
  });
});
