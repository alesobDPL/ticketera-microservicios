import { once } from 'node:events';
import { createServer } from 'node:net';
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
import request from 'supertest';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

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

describe('Salud de pagos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let rabbit: StartedTestContainer | undefined;
  let app: NestExpressApplication;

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
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
        PASARELA_URL: 'http://127.0.0.1:4010',
        OUTBOX_RELAY_ENABLED: 'false',
        LOG_LEVEL: 'silent',
      }),
    );
    await app.init();
  }, 240_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([rabbit?.stop(), postgres?.stop()]);
    }
  });

  async function ready(status: number) {
    const deadline = Date.now() + 15_000;
    const server = request(app.getHttpServer());
    do {
      const response = await server.get('/health/ready');
      if (response.status === status) return response;
      await delay(50);
    } while (Date.now() < deadline);
    throw new Error(`Readiness no devolvió ${status}`);
  }

  it('devuelve 200 en ready con PostgreSQL y RabbitMQ disponibles', async () => {
    const response = await ready(200);
    expect(response.body.info).toEqual({
      postgres: { status: 'up' },
      rabbitmq: { status: 'up' },
    });
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });

  it('devuelve 503 en ready con RabbitMQ detenido y conserva live 200', async () => {
    await rabbit?.stop();
    rabbit = undefined;
    const response = await ready(503);
    expect(response.body.error.rabbitmq).toEqual({ status: 'down' });
    expect(response.body.info.postgres).toEqual({ status: 'up' });
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });
});
