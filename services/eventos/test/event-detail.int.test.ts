import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { ApiErrorSchema, CatalogEventDetailSchema } from '@ticketera/contracts';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { seedCatalog } from '../src/catalog/seed';
import { readConfig } from '../src/config';
import { CatalogDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';

jest.setTimeout(120_000);

const seedFile = join(__dirname, '../../../infra/seed/catalog.json');
const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const venueId = '0b6f3c1e-5a2d-4c8e-9f1a-7d2e4b6a8c01';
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
    imports: [AppModule.register(config, { write: () => {} })],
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

it('devuelve el detalle de Gala de Verano con 112 asientos en orden de fila y número', async () => {
  const response = await request(app.getHttpServer())
    .get(`/events/${galaId}`)
    .expect(200);
  const detail = CatalogEventDetailSchema.parse(response.body);
  expect(response.body).toEqual(detail);
  expect(detail.event).toEqual({
    id: galaId,
    name: 'Gala de Verano',
    startsAt: '2028-01-22T23:00:00.000Z',
    priceClp: 18_000,
    featured: true,
    venue: { id: venueId, name: 'Teatro Central', city: 'Santiago' },
  });

  const rows = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  expect(detail.layout).toEqual({ rows, seatsPerRow: 14, aisleAfter: 7 });
  expect(detail.seats.map(({ seatId }) => seatId)).toEqual(
    rows.flatMap((row) =>
      Array.from({ length: 14 }, (_, index) => `${row}${index + 1}`),
    ),
  );
});

it('devuelve la etiqueta del asiento guardada en la base del catálogo', async () => {
  const db = app.get(CatalogDatabase);
  const updateSeat = db
    .updateTable('seats')
    .where('venue_id', '=', venueId)
    .where('seat_id', '=', 'A1');
  const label = 'Asiento accesible A1';
  await updateSeat.set({ label }).execute();
  try {
    const response = await request(app.getHttpServer())
      .get(`/events/${galaId}`)
      .expect(200);
    const { seats } = CatalogEventDetailSchema.parse(response.body);
    expect(seats[0]).toEqual({ seatId: 'A1', row: 'A', number: 1, label });
  } finally {
    await updateSeat.set({ label: 'A1' }).execute();
  }
});

it.each([
  ['3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a99', 404, 'event_not_found'],
  ['abc', 400, 'invalid_request'],
])('valida el contrato de error para %s', async (id, status, code) => {
  const response = await request(app.getHttpServer())
    .get(`/events/${id}`)
    .expect(status);
  const body = ApiErrorSchema.parse(response.body);
  expect(response.body).toEqual(body);
  expect(body.error.code).toBe(code);
});
