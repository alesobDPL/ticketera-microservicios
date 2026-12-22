import type { INestApplication } from '@nestjs/common';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import request from 'supertest';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';

describe('health de gateway', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: INestApplication;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('gateway_db')
      .start();
    redis = await new RedisContainer('redis:7-alpine').start();
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        JWT_SECRET: 'clave-de-prueba-de-al-menos-32-caracteres',
        EVENTOS_URL: 'http://127.0.0.1:1',
        RESERVAS_URL: 'http://localhost:4002',
        ENTRADAS_AVISOS_URL: 'http://localhost:4003',
        LOG_LEVEL: 'silent',
      }),
    );
    await app.init();
  }, 120_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  }, 30_000);

  it('responde 200 en /health/live', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });

  it('responde 200 en /health/ready con PostgreSQL y Redis disponibles', async () => {
    const response = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(response.body.details).toEqual({
      postgres: { status: 'up' },
      redis: { status: 'up' },
    });
  });

  it('responde 503 en /health/ready cuando Redis se detiene', async () => {
    await redis?.stop();
    redis = undefined;
    const response = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(503);
    expect(response.body.details).toEqual({
      postgres: { status: 'up' },
      redis: { status: 'down' },
    });
  }, 30_000);
});
