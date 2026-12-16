import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import {
  AvailabilityCountsSchema,
  INTERNAL_USER_HEADER,
  SeatStatesSchema,
} from '@ticketera/contracts';
import request from 'supertest';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const jazzId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a14';

describe('Plano y disponibilidad', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'false',
        LOG_LEVEL: 'silent',
      }),
    );
    await app.init();
    server = request(app.getHttpServer());
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  });

  async function seatStates(eventId: string) {
    const response = await server
      .get(`/events/${eventId}/seat-states`)
      .expect(200);
    return SeatStatesSchema.parse(response.body);
  }

  async function availability() {
    const response = await server.get('/availability').expect(200);
    return AvailabilityCountsSchema.parse(response.body);
  }

  it('devuelve los asientos sembrados, los conteos y el plano vacío', async () => {
    const gala = await seatStates(galaId);
    const jazz = await seatStates(jazzId);
    expect(gala.seats).toHaveLength(112);
    expect(gala.seats.every(({ status }) => status === 'available')).toBe(true);
    expect(jazz.seats).toHaveLength(112);
    expect(jazz.seats.every(({ status }) => status === 'sold')).toBe(true);
    expect((await availability()).events).toContainEqual({
      eventId: jazzId,
      total: 112,
      available: 0,
    });
    const unknownId = randomUUID();
    expect(await seatStates(unknownId)).toEqual({
      eventId: unknownId,
      seats: [],
    });
  });

  it('actualiza el plano y los conteos al retener y al soltar', async () => {
    const userId = randomUUID();
    const before = await seatStates(galaId);
    const counts = await availability();
    const { body } = await server
      .post('/reservations')
      .set(INTERNAL_USER_HEADER, userId)
      .send({
        eventId: galaId,
        seatIds: ['A1', 'A2'],
        buyer: { type: 'guest', name: 'Invitado', email: 'guest@demo.local' },
        event: {
          name: 'Gala de Verano',
          startsAt: '2028-01-22T23:00:00Z',
          priceClp: 18000,
        },
      })
      .expect(201);

    expect(
      (await seatStates(galaId)).seats.filter(
        ({ status }) => status === 'held',
      ),
    ).toEqual([
      { seatId: 'A1', status: 'held' },
      { seatId: 'A2', status: 'held' },
    ]);
    expect((await availability()).events).toContainEqual({
      eventId: galaId,
      total: 112,
      available: 110,
    });

    await server
      .delete(`/reservations/${body.reservation.id}`)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(204);
    expect(await seatStates(galaId)).toEqual(before);
    expect(await availability()).toEqual(counts);
  });

  it('responde desde PostgreSQL y registra un aviso si Redis se detiene', async () => {
    const before = await seatStates(galaId);
    const counts = await availability();
    const warn = jest.spyOn(Logger.prototype, 'warn');
    try {
      await redis?.stop();
      redis = undefined;
      expect(await seatStates(galaId)).toEqual(before);
      expect(await availability()).toEqual(counts);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          msg: 'Falló la lectura de la caché de disponibilidad',
        }),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
