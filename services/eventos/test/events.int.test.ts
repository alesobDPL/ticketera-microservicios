import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  CatalogEventListSchema,
  CORRELATION_HEADER,
} from '@ticketera/contracts';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { seedCatalog } from '../src/catalog/seed';
import { readConfig } from '../src/config';
import { CatalogDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';

jest.setTimeout(120_000);

const seedFile = join(__dirname, '../../../infra/seed/catalog.json');
const logs: unknown[] = [];
let postgres: StartedPostgreSqlContainer | undefined;
let app: INestApplication;

beforeAll(async () => {
  postgres = await new PostgreSqlContainer('postgres:17-alpine')
    .withDatabase('eventos_db')
    .start();
  const config = readConfig({
    DATABASE_URL: postgres.getConnectionUri(),
    SEED_FILE: seedFile,
  });
  const module = await Test.createTestingModule({
    imports: [
      AppModule.register(config, {
        write: (line) => logs.push(JSON.parse(line)),
      }),
    ],
  }).compile();
  app = module.createNestApplication();
  const db = app.get(CatalogDatabase);
  await migrateDatabase(db);
  await seedCatalog(db, config.SEED_FILE);
  await app.init();
});

afterAll(async () => {
  try {
    await app?.close();
  } finally {
    await postgres?.stop();
  }
});

it('devuelve el catálogo ordenado por fecha con el contrato compartido', async () => {
  const response = await request(app.getHttpServer())
    .get('/events')
    .expect(200);
  const { events } = CatalogEventListSchema.parse(response.body);
  expect(response.body).toEqual({ events });
  expect(events.map(({ name }) => name)).toEqual([
    'Gala de Verano',
    'Stand-up: Humor de Oficina',
    'Festival Rock del Sur',
    'Noche de Jazz en el Puerto',
  ]);
  expect(events[0]).toMatchObject({
    priceClp: 18000,
    featured: true,
    venue: { name: 'Teatro Central' },
  });
});

it('propaga el correlation id de gateway en la respuesta y en el log JSON', async () => {
  const correlationId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
  await request(app.getHttpServer())
    .get('/events')
    .set(CORRELATION_HEADER, correlationId)
    .expect(200)
    .expect(CORRELATION_HEADER, correlationId);

  expect(logs).toContainEqual(
    expect.objectContaining({
      service: 'eventos',
      instanceId: expect.any(String),
      correlationId,
      level: 'info',
      msg: expect.any(String),
    }),
  );
});
