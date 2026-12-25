import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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
  INTERNAL_USER_HEADER,
  MESSAGE_TYPES,
  ReservationDemoExpiredSchema,
  ReservationResponseSchema,
  type UserType,
} from '@ticketera/contracts';
import { sql } from 'kysely';
import request from 'supertest';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { REDIS, ReservasRedis } from '../src/redis';
import { DemoExpirySweeper } from '../src/sweep/demo-expiry.sweeper';

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const invariant = readFileSync(
  resolve(__dirname, '../../../load/k6/invariant.sql'),
  'utf8',
)
  .split(';')
  .filter((query) => query.trim());

describe('Barrido demo de compras de invitado (vencer_ya)', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;
  let db: ReservasDatabase;
  let redisClient: ReservasRedis;
  let sweeper: DemoExpirySweeper;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'false',
        OUTBOX_RELAY_ENABLED: 'false',
        LOG_LEVEL: 'silent',
      }),
    );
    await app.listen(0, '127.0.0.1');
    server = request(app.getHttpServer());
    db = app.get(ReservasDatabase);
    redisClient = app.get(REDIS);
    sweeper = app.get(DemoExpirySweeper);
  });

  beforeEach(async () => {
    await redisClient.flushdb();
    await db
      .updateTable('event_seats')
      .set({ status: 'available', reservation_id: null })
      .where('status', 'in', ['held', 'sold'])
      .execute();
    await db.deleteFrom('reservation_seats').execute();
    await db.deleteFrom('reservations').execute();
    await db.deleteFrom('outbox').execute();
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  });

  async function hold(seatId: string, buyerType: UserType = 'guest') {
    const userId = randomUUID();
    const { body } = await server
      .post('/reservations')
      .set(INTERNAL_USER_HEADER, userId)
      .send({
        eventId: galaId,
        seatIds: [seatId],
        buyer: { type: buyerType, name: 'Invitado', email: 'guest@demo.local' },
        event: {
          name: 'Gala de Verano',
          startsAt: '2028-01-22T23:00:00Z',
          priceClp: 18000,
        },
      })
      .expect(201);
    return { id: ReservationResponseSchema.parse(body).reservation.id, userId };
  }

  async function confirm(id: string, minutesAgo: number) {
    await db
      .updateTable('event_seats')
      .set({ status: 'sold' })
      .where('reservation_id', '=', id)
      .execute();
    await db
      .updateTable('reservations')
      .set({
        status: 'CONFIRMED',
        status_reason: 'confirmed',
        confirmed_at: sql<Date>`now() - (${minutesAgo}::text || ' minutes')::interval`,
      })
      .where('id', '=', id)
      .execute();
  }

  async function getReservation(id: string) {
    return db
      .selectFrom('reservations')
      .select(['status', 'status_reason', 'user_id'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  }

  function getSeat(seatId: string) {
    return db
      .selectFrom('event_seats')
      .select(['status', 'reservation_id'])
      .where('event_id', '=', galaId)
      .where('seat_id', '=', seatId)
      .executeTakeFirstOrThrow();
  }

  function outbox(id: string, type: string) {
    return db
      .selectFrom('outbox')
      .selectAll()
      .where('type', '=', type)
      .where(sql<string>`payload->'payload'->>'reservationId'`, '=', id)
      .execute();
  }

  async function assertInvariant() {
    for (const query of invariant) {
      expect((await sql.raw(query).execute(db)).rows).toEqual([]);
    }
  }

  it('vence una compra de invitado confirmada hace 31 minutos, libera el asiento y emite reservation.demo_expired', async () => {
    const { id, userId } = await hold('G1');
    await confirm(id, 31);

    expect(await sweeper.runOnce()).toEqual({ expired: 1, skipped: false });

    const stored = await getReservation(id);
    expect(stored).toEqual({
      status: 'DEMO_EXPIRED',
      status_reason: 'confirmed',
      user_id: userId,
    });
    expect(await getSeat('G1')).toEqual({
      status: 'available',
      reservation_id: null,
    });
    const rows = await outbox(id, MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED);
    expect(rows).toHaveLength(1);
    expect(ReservationDemoExpiredSchema.parse(rows[0].payload).payload).toEqual(
      { reservationId: id, userId },
    );
    await assertInvariant();
  });

  it('una compra de invitado confirmada hace 29 minutos no cambia', async () => {
    const { id } = await hold('G2');
    await confirm(id, 29);

    expect(await sweeper.runOnce()).toEqual({ expired: 0, skipped: false });

    const stored = await getReservation(id);
    expect(stored.status).toBe('CONFIRMED');
    expect(await getSeat('G2')).toEqual({
      status: 'sold',
      reservation_id: id,
    });
  });

  it('una compra de un usuario con cuenta fija no vence aunque tenga 31 minutos', async () => {
    const { id } = await hold('G3', 'fixed');
    await confirm(id, 31);

    expect(await sweeper.runOnce()).toEqual({ expired: 0, skipped: false });

    const stored = await getReservation(id);
    expect(stored.status).toBe('CONFIRMED');
    expect(await getSeat('G3')).toEqual({
      status: 'sold',
      reservation_id: id,
    });
  });

  it('dos barridos en paralelo emiten un solo evento', async () => {
    const { id } = await hold('G4');
    await confirm(id, 31);

    const [first, second] = await Promise.all([
      sweeper.runOnce(),
      sweeper.runOnce(),
    ]);

    const results = [first, second];
    expect(results.filter((result) => result.skipped)).toHaveLength(1);
    expect(results.reduce((total, result) => total + result.expired, 0)).toBe(
      1,
    );
    expect((await getReservation(id)).status).toBe('DEMO_EXPIRED');
    expect(await outbox(id, MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED)).toHaveLength(
      1,
    );
  });

  it('el asiento liberado se puede volver a reservar y el invariante no falla', async () => {
    const { id } = await hold('G5');
    await confirm(id, 31);
    expect(await sweeper.runOnce()).toEqual({ expired: 1, skipped: false });
    expect(await getSeat('G5')).toEqual({
      status: 'available',
      reservation_id: null,
    });

    const again = await hold('G5');

    expect(await getSeat('G5')).toEqual({
      status: 'held',
      reservation_id: again.id,
    });
    await assertInvariant();
  });

  it('con GUEST_PURCHASE_TTL_MIN en 0 el barrido demo no arranca', async () => {
    const { id } = await hold('G6');
    await confirm(id, 31);
    const disabledApp = await createApp(
      readConfig({
        DATABASE_URL: postgres!.getConnectionUri(),
        REDIS_URL: redis!.getConnectionUrl(),
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'true',
        SWEEP_INTERVAL_MS: '150',
        GUEST_PURCHASE_TTL_MIN: '0',
        OUTBOX_RELAY_ENABLED: 'false',
        LOG_LEVEL: 'silent',
      }),
    );
    try {
      await disabledApp.init();
      await delay(600);
      expect((await getReservation(id)).status).toBe('CONFIRMED');
    } finally {
      await disabledApp.close();
    }
  });
});
