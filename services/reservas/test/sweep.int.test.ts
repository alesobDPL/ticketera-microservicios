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
  INTERNAL_USER_HEADER,
  ReservationExpiredSchema,
  ReservationResponseSchema,
  SeatStatesSchema,
  type ReservationStatus,
} from '@ticketera/contracts';
import { sql } from 'kysely';
import request from 'supertest';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { REDIS, ReservasRedis } from '../src/redis';
import { AvailabilityCache } from '../src/seats/availability.cache';
import { ExpirySweeper } from '../src/sweep/expiry.sweeper';

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const lockKey = 'reservas:sweep-lock';
const seatStatesKey = `seat-states:${galaId}`;

describe('Barrido de reservas vencidas', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;
  let db: ReservasDatabase;
  let redisClient: ReservasRedis;
  let cache: AvailabilityCache;
  let sweeper: ExpirySweeper;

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
    cache = app.get(AvailabilityCache);
    sweeper = app.get(ExpirySweeper);
  });

  beforeEach(async () => {
    await redisClient.flushdb();
    await db
      .updateTable('event_seats')
      .set({ status: 'available', reservation_id: null })
      .where('status', '=', 'held')
      .execute();
    await db.deleteFrom('reservation_seats').execute();
    await db.deleteFrom('reservations').execute();
    await db.deleteFrom('outbox').execute();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  });

  async function hold(seatId = 'F7') {
    const userId = randomUUID();
    const { body } = await server
      .post('/reservations')
      .set(INTERNAL_USER_HEADER, userId)
      .send({
        eventId: galaId,
        seatIds: [seatId],
        buyer: { type: 'guest', name: 'Invitado', email: 'guest@demo.local' },
        event: {
          name: 'Gala de Verano',
          startsAt: '2028-01-22T23:00:00Z',
          priceClp: 18000,
        },
      })
      .expect(201);
    return { id: ReservationResponseSchema.parse(body).reservation.id, userId };
  }

  async function expire(id: string) {
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', id)
      .execute();
  }

  async function getStatus(id: string) {
    const reservation = await db
      .selectFrom('reservations')
      .select('status')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return reservation.status;
  }

  function getSeat(seatId: string) {
    return db
      .selectFrom('event_seats')
      .select(['status', 'reservation_id'])
      .where('event_id', '=', galaId)
      .where('seat_id', '=', seatId)
      .executeTakeFirstOrThrow();
  }

  async function getPlanSeat(seatId: string) {
    const { body } = await server
      .get(`/events/${galaId}/seat-states`)
      .expect(200);
    return SeatStatesSchema.parse(body).seats.find(
      (seat) => seat.seatId === seatId,
    );
  }

  it('vence la retención, libera el asiento y actualiza el plano del siguiente pedido', async () => {
    const { id } = await hold();
    await expire(id);
    expect(await getPlanSeat('F7')).toEqual({ seatId: 'F7', status: 'held' });
    await server.get('/availability').expect(200);
    // Mantiene los datos obsoletos durante toda la prueba si el barrido no los borra.
    expect(await redisClient.expire(seatStatesKey, 60)).toBe(1);
    expect(await redisClient.expire('availability', 60)).toBe(1);

    expect(await sweeper.runOnce()).toEqual({ expired: 1, skipped: false });

    expect(await getStatus(id)).toBe('EXPIRED');
    expect(
      await db
        .selectFrom('reservations')
        .select('status_reason')
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status_reason: 'hold_expired' });
    const message = await db
      .selectFrom('outbox')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(ReservationExpiredSchema.parse(message.payload).payload).toEqual({
      reservationId: id,
      eventId: galaId,
      reason: 'hold_expired',
    });
    expect(await getSeat('F7')).toEqual({
      status: 'available',
      reservation_id: null,
    });
    expect(await redisClient.exists(seatStatesKey, 'availability')).toBe(0);
    expect(await getPlanSeat('F7')).toEqual({
      seatId: 'F7',
      status: 'available',
    });
  });

  it('conserva las retenciones vigentes y las reservas de otros estados', async () => {
    const current = await hold();
    const otherReservations = await Promise.all(
      (['CANCELLED', 'PAYMENT_PENDING', 'CONFIRMED'] as const).map(
        async (status, index) => {
          const booking = await hold(`F${index + 1}`);
          if (status !== 'PAYMENT_PENDING') await expire(booking.id);
          await db
            .updateTable('reservations')
            .set({ status })
            .where('id', '=', booking.id)
            .execute();
          return { id: booking.id, status };
        },
      ),
    );

    expect(await sweeper.runOnce()).toEqual({ expired: 0, skipped: false });

    expect(await getStatus(current.id)).toBe('HELD');
    expect(await getSeat('F7')).toEqual({
      status: 'held',
      reservation_id: current.id,
    });
    for (const { id, status } of otherReservations) {
      expect(await getStatus(id)).toBe(status);
    }
  });

  it('vence el plazo de pago y escribe reservation.expired', async () => {
    const { id, userId } = await hold();
    await server
      .post(`/reservations/${id}/pay`)
      .set(INTERNAL_USER_HEADER, userId)
      .set('idempotency-key', randomUUID())
      .send({ demoFault: 'none' })
      .expect(202);
    await expire(id);
    expect(await sweeper.runOnce()).toEqual({ expired: 1, skipped: false });
    expect(
      await db
        .selectFrom('reservations')
        .select(['status', 'status_reason'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: 'EXPIRED', status_reason: 'payment_expired' });
    expect(await getSeat('F7')).toEqual({
      status: 'available',
      reservation_id: null,
    });
    const message = await db
      .selectFrom('outbox')
      .selectAll()
      .where('type', '=', 'reservation.expired')
      .executeTakeFirstOrThrow();
    expect(ReservationExpiredSchema.parse(message.payload).payload).toEqual({
      reservationId: id,
      eventId: galaId,
      reason: 'payment_expired',
    });
  });

  it('procesa 150 reservas en una vuelta e invalida cada evento una sola vez', async () => {
    const otherEventId = randomUUID();
    const ids = Array.from({ length: 150 }, () => randomUUID());
    await db
      .insertInto('reservations')
      .values(
        ids.map((id, index) => ({
          id,
          user_id: randomUUID(),
          buyer_type: 'guest' as const,
          buyer_name: 'Invitado',
          buyer_email: 'guest@demo.local',
          event_id: index < 75 ? galaId : otherEventId,
          event_name: 'Evento de prueba',
          event_starts_at: new Date('2028-01-22T23:00:00Z'),
          price_clp: 18000,
          status: 'HELD' as const,
          expires_at: sql<Date>`now() - interval '1 second'`,
          total_clp: 18000,
          correlation_id: id,
        })),
      )
      .execute();
    const invalidate = jest.spyOn(cache, 'invalidate');

    expect(await sweeper.runOnce()).toEqual({ expired: 150, skipped: false });

    const rows = await db.selectFrom('reservations').select('status').execute();
    expect(rows).toHaveLength(150);
    expect(new Set(rows.map(({ status }) => status))).toEqual(
      new Set(['EXPIRED']),
    );
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith(
      expect.arrayContaining([galaId, otherEventId]),
    );
    expect(invalidate.mock.calls[0][0]).toHaveLength(2);
  });

  it('omite la vuelta cuando otra réplica tiene el lock', async () => {
    const { id } = await hold();
    await expire(id);
    await redisClient.set(lockKey, 'otra-replica', 'PX', 30_000, 'NX');

    expect(await sweeper.runOnce()).toEqual({ expired: 0, skipped: true });

    expect(await getStatus(id)).toBe('HELD');
    expect(await getSeat('F7')).toEqual({ status: 'held', reservation_id: id });
  });

  it('omite una reserva con un asiento bloqueado y procesa las demás', async () => {
    const locked = await hold();
    const free = await hold('F8');
    await expire(locked.id);
    await expire(free.id);

    await db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('event_seats')
        .select('seat_id')
        .where('event_id', '=', galaId)
        .where('seat_id', '=', 'F7')
        .forUpdate()
        .executeTakeFirstOrThrow();
      const log = jest.spyOn(Logger.prototype, 'error');
      expect(await sweeper.runOnce()).toEqual({ expired: 1, skipped: false });
      expect(log).not.toHaveBeenCalled();
      expect(await getStatus(locked.id)).toBe('HELD');
      expect(await getStatus(free.id)).toBe('EXPIRED');
    });
  });

  it('libera el asiento si el barrido y DELETE compiten 20 veces', async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await redisClient.del(lockKey);
      const { id, userId } = await hold();
      await expire(id);
      const [result, response] = await Promise.all([
        sweeper.runOnce(),
        server.delete(`/reservations/${id}`).set(INTERNAL_USER_HEADER, userId),
      ]);
      const finalStatus: ReservationStatus = await getStatus(id);

      expect(result.skipped).toBe(false);
      expect([204, 409]).toContain(response.status);
      expect(finalStatus).toBe(
        response.status === 204 ? 'CANCELLED' : 'EXPIRED',
      );
      expect(result.expired).toBe(finalStatus === 'EXPIRED' ? 1 : 0);
      expect(await getSeat('F7')).toEqual({
        status: 'available',
        reservation_id: null,
      });
    }
  });

  it('barre y registra un aviso con Redis detenido', async () => {
    const { id } = await hold();
    await expire(id);
    const warn = jest.spyOn(Logger.prototype, 'warn');
    await redis?.stop();
    redis = undefined;

    expect(await sweeper.runOnce()).toEqual({ expired: 1, skipped: false });

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: expect.stringContaining('sin lock'),
      }),
    );
    expect(await getStatus(id)).toBe('EXPIRED');
    expect(await getSeat('F7')).toEqual({
      status: 'available',
      reservation_id: null,
    });
  });
});
