import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createAmqpConnection } from '@ticketera/messaging';
import { getInstanceId } from '@ticketera/observability';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { readConfig } from '../src/config';
import { PostgresHealthIndicator } from '../src/health/health.controller';

jest.mock('@ticketera/messaging', () => ({
  ...jest.requireActual('@ticketera/messaging'),
  createAmqpConnection: jest.fn(),
}));

const createConnection = jest.mocked(createAmqpConnection);
const rabbitmqUrl = 'amqp://localhost:5672';

function fakeConnection(connected = true) {
  const calls: string[] = [];
  const published: { exchange: string; routingKey: string; body: unknown }[] =
    [];
  const channel = {
    on: jest.fn(),
    publish: jest.fn(
      async (exchange: string, routingKey: string, content: Buffer) => {
        published.push({
          exchange,
          routingKey,
          body: JSON.parse(content.toString('utf8')),
        });
        return true;
      },
    ),
    // La telemetría cierra su canal dentro de stop().
    close: jest.fn(async () => {
      calls.push('telemetry.stop');
    }),
  };
  const connection = {
    isConnected: () => connected,
    createChannel: jest.fn(() => channel),
    close: jest.fn(async () => {
      calls.push('connection.close');
    }),
  };
  createConnection.mockReturnValue(
    connection as unknown as ReturnType<typeof createAmqpConnection>,
  );
  return { calls, published, connection };
}

async function startApp(
  environment: NodeJS.ProcessEnv,
  postgresStatus: 'up' | 'down' = 'up',
): Promise<INestApplication> {
  const config = readConfig({
    DATABASE_URL: 'postgresql://eventos:demo@localhost:1/eventos_db',
    SEED_FILE: 'infra/seed/catalog.json',
    LOG_LEVEL: 'silent',
    ...environment,
  });
  const module = await Test.createTestingModule({
    imports: [AppModule.register(config)],
  })
    .overrideProvider(PostgresHealthIndicator)
    .useValue({
      check: async () => ({ postgres: { status: postgresStatus } }),
    })
    .compile();
  const app = module.createNestApplication({ logger: false });
  await app.init();
  return app;
}

describe('Latido de eventos', () => {
  beforeEach(() => {
    createConnection.mockReset();
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('sin RABBITMQ_URL no crea conexión', async () => {
    const app = await startApp({});
    await jest.advanceTimersByTimeAsync(5_000);
    await app.close();

    expect(createConnection).not.toHaveBeenCalled();
  });

  it('publica un latido al arrancar y cada 5 s', async () => {
    const { published } = fakeConnection();
    const app = await startApp({ RABBITMQ_URL: rabbitmqUrl });
    await jest.advanceTimersByTimeAsync(0);

    expect(createConnection).toHaveBeenCalledWith(
      expect.objectContaining({ url: rabbitmqUrl }),
    );
    expect(published).toEqual([
      {
        exchange: 'demo.traces',
        routingKey: 'heartbeat.eventos',
        body: {
          kind: 'heartbeat',
          service: 'eventos',
          instanceId: getInstanceId(),
          health: 'up',
          breaker: null,
          queueDepth: null,
          occurredAt: expect.any(String),
        },
      },
    ]);

    await jest.advanceTimersByTimeAsync(4_999);
    expect(published).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(published).toHaveLength(2);
    await app.close();
  });

  it('informa degraded con PostgreSQL caído', async () => {
    const { published } = fakeConnection();
    const app = await startApp({ RABBITMQ_URL: rabbitmqUrl }, 'down');
    await jest.advanceTimersByTimeAsync(0);

    expect(published[0]?.body).toMatchObject({ health: 'degraded' });
    await app.close();
  });

  it('al cerrar detiene el latido y después cierra la conexión', async () => {
    const { calls, published } = fakeConnection();
    const app = await startApp({ RABBITMQ_URL: rabbitmqUrl });
    await jest.advanceTimersByTimeAsync(0);

    await app.close();
    await jest.advanceTimersByTimeAsync(10_000);

    expect(calls).toEqual(['telemetry.stop', 'connection.close']);
    expect(published).toHaveLength(1);
  });

  it('responde ready con RabbitMQ desconectado', async () => {
    fakeConnection(false);
    const app = await startApp({ RABBITMQ_URL: rabbitmqUrl });
    jest.useRealTimers();

    await request(app.getHttpServer()).get('/health/ready').expect(200);
    await app.close();
  });
});
