import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { sql } from 'kysely';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { readConfig } from '../src/config';
import { CatalogDatabase } from '../src/db/database';

jest.setTimeout(120_000);

let postgres: StartedPostgreSqlContainer | undefined;
let app: INestApplication;

beforeAll(async () => {
  postgres = await new PostgreSqlContainer('postgres:17-alpine')
    .withDatabase('eventos_db')
    .start();
  const config = readConfig({
    DATABASE_URL: postgres.getConnectionUri(),
    SEED_FILE: join(__dirname, '../../../infra/seed/catalog.json'),
  });
  const module = await Test.createTestingModule({
    imports: [AppModule.register(config)],
  }).compile();
  app = module.createNestApplication({ logger: false });
  await app.init();
});

afterAll(async () => {
  try {
    await app?.close();
  } finally {
    await postgres?.stop();
  }
});

it('responde 200 en live y ready con PostgreSQL disponible', async () => {
  const server = app.getHttpServer();
  await request(server).get('/health/live').expect(200);
  await request(server).get('/health/ready').expect(200);
});

it('agota el tiempo de espera de una consulta que supera un segundo', async () => {
  const db = app.get(CatalogDatabase);
  await expect(sql`select pg_sleep(2)`.execute(db)).rejects.toMatchObject({
    code: '57014',
  });
});

it('responde 503 en ready y mantiene live en 200 cuando se detiene PostgreSQL', async () => {
  await postgres!.stop();
  postgres = undefined;

  const server = app.getHttpServer();
  await request(server).get('/health/ready').expect(503);
  await request(server).get('/health/live').expect(200);
});
