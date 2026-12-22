import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RabbitMQContainer,
  type StartedRabbitMQContainer,
} from '@testcontainers/rabbitmq';
import request from 'supertest';
import { ENTRADAS_CONFIG, readConfig } from '../src/config';
import { EntradasDatabase } from '../src/db/database';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

describe('Salud de entradas y avisos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
  let app: NestExpressApplication;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    rabbit = await new RabbitMQContainer('rabbitmq:4-management-alpine').start();
    const config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      RABBITMQ_URL: rabbit.getAmqpUrl(),
      SMTP_URL: 'smtp://127.0.0.1:1',
      TICKET_HMAC_SECRET: 'x'.repeat(32),
      LOG_LEVEL: 'silent',
    });
    app = await createApp(config);
    await app.init();
    expect(app.get(ENTRADAS_CONFIG)).toEqual(config);
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([rabbit?.stop(), postgres?.stop()]);
    }
  });

  it('arranca, migra y devuelve 200 con PostgreSQL y sin RabbitMQ', async () => {
    const db = app.get(EntradasDatabase);
    expect(await db.selectFrom('tickets').selectAll().execute()).toEqual([]);
    const server = request(app.getHttpServer());
    const response = await server.get('/health/ready').expect(200);
    expect(response.body.info).toEqual({
      postgres: { status: 'up' },
      rabbitmq: { status: 'up' },
    });
    await server.get('/health/live').expect(200);
  });

  it('devuelve 503 con PostgreSQL detenido y conserva live 200', async () => {
    await postgres?.stop();
    postgres = undefined;
    const server = request(app.getHttpServer());
    const response = await server.get('/health/ready').expect(503);
    expect(response.body.error).toEqual({ postgres: { status: 'down' } });
    expect(response.body.info).toEqual({ rabbitmq: { status: 'up' } });
    await server.get('/health/live').expect(200);
  });
});
