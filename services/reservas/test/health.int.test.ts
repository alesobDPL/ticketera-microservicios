import { resolve } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import request from 'supertest';
import { readConfig, type ReservasConfig } from '../src/config';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

describe('Salud de reservas', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: NestExpressApplication | undefined;
  let config: ReservasConfig;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: redis.getConnectionUrl(),
      SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
      SWEEP_ENABLED: 'false',
      LOG_LEVEL: 'silent',
    });
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  });

  it('detiene el arranque cuando el catálogo es inválido', async () => {
    await expect(
      createApp({ ...config, SEED_FILE: __filename }),
    ).rejects.toThrow('No se pudo leer el seed de catálogo');
  });

  it('devuelve 200 con ambas dependencias y 503 cuando Redis se detiene', async () => {
    app = await createApp(config);
    await app.init();
    const server = request(app.getHttpServer());

    await server
      .get('/health/ready')
      .expect(200)
      .expect(({ body }) => {
        expect(body.info).toEqual({
          postgres: { status: 'up' },
          redis: { status: 'up' },
        });
      });

    await redis?.stop();
    redis = undefined;

    await server
      .get('/health/ready')
      .expect(503)
      .expect(({ body }) => {
        expect(body.error.redis).toEqual({ status: 'down' });
      });
    await server.get('/health/live').expect(200);
  });
});
