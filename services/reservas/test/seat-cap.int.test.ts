import { randomUUID } from 'node:crypto';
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
import {
  ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_HEADER,
  MESSAGE_TYPES,
  ReservationResponseSchema,
} from '@ticketera/contracts';
import { buildEnvelope } from '@ticketera/messaging';
import { sql } from 'kysely';
import request from 'supertest';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { PaymentResultHandler } from '../src/payments/payment-result.handler';
import { DemoExpirySweeper } from '../src/sweep/demo-expiry.sweeper';
import { ExpirySweeper } from '../src/sweep/expiry.sweeper';

const mockLogLines: string[] = [];
jest.mock('@ticketera/observability', () => {
  const observability = jest.requireActual<
    typeof import('@ticketera/observability')
  >('@ticketera/observability');
  return {
    ...observability,
    createLoggerParams(
      options: Parameters<typeof observability.createLoggerParams>[0],
    ) {
      return observability.createLoggerParams({
        ...options,
        destination: {
          write: (line: string) => {
            mockLogLines.push(line);
          },
        },
      });
    },
  };
});

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const buyer = { type: 'guest', name: 'Invitado', email: 'guest@demo.local' };
const event = {
  name: 'Gala de Verano',
  startsAt: '2028-01-22T23:00:00Z',
  priceClp: 18000,
};

const newClientKey = () => `${randomUUID()}${randomUUID()}`.replaceAll('-', '');

describe('Tope de asientos por IP', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;
  let db: ReservasDatabase;

  function createReservas(env: NodeJS.ProcessEnv = {}) {
    return createApp(
      readConfig({
        DATABASE_URL: postgres!.getConnectionUri(),
        REDIS_URL: redis!.getConnectionUrl(),
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'false',
        OUTBOX_RELAY_ENABLED: 'false',
        LOG_LEVEL: 'trace',
        ...env,
      }),
    );
  }

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    app = await createReservas({ SEATS_PER_IP_MAX: '6' });
    await app.listen(0, '127.0.0.1');
    server = request(app.getHttpServer());
    db = app.get(ReservasDatabase);
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop()]);
    }
  });

  // Cada prueba parte con el plano libre y reparte las filas B a H, de 14 columnas.
  let nextSeat = 0;
  beforeEach(async () => {
    nextSeat = 0;
    await db
      .updateTable('event_seats')
      .set({ status: 'available', reservation_id: null })
      .where('reservation_id', 'is not', null)
      .execute();
    await db.deleteFrom('reservation_seats').execute();
    await db.deleteFrom('reservations').execute();
    await db.deleteFrom('outbox').execute();
  });
  function freeSeats(count: number): string[] {
    return Array.from({ length: count }, () => {
      const index = nextSeat++;
      return `${'BCDEFGH'[Math.floor(index / 14)]}${(index % 14) + 1}`;
    });
  }

  function hold(
    clientKey: string | undefined,
    seatIds: string[],
    userId: string = randomUUID(),
  ) {
    return server
      .post('/reservations')
      .set(INTERNAL_USER_HEADER, userId)
      .send({ eventId: galaId, seatIds, buyer, event, clientKey });
  }

  async function held(clientKey: string, count: number) {
    const userId = randomUUID();
    const { body } = await hold(clientKey, freeSeats(count), userId).expect(
      201,
    );
    return { userId, id: ReservationResponseSchema.parse(body).reservation.id };
  }

  const limitError = {
    error: {
      code: 'ip_seat_limit',
      message: ERROR_CODES.ip_seat_limit.message,
    },
  };

  function storedReservations(userId: string) {
    return db
      .selectFrom('reservations')
      .select(['id', 'client_key'])
      .where('user_id', '=', userId)
      .execute();
  }

  function seatStatuses(seatIds: string[]) {
    return db
      .selectFrom('event_seats')
      .select(['status', 'reservation_id'])
      .where('event_id', '=', galaId)
      .where('seat_id', 'in', seatIds)
      .execute();
  }

  function pay({ id, userId }: { id: string; userId: string }) {
    return server
      .post(`/reservations/${id}/pay`)
      .set(INTERNAL_USER_HEADER, userId)
      .set(IDEMPOTENCY_KEY_HEADER, randomUUID())
      .send({ demoFault: 'none' })
      .expect(202);
  }

  async function paymentResult(
    reservationId: string,
    result: 'approved' | 'rejected',
  ) {
    const envelope = {
      correlationId: randomUUID(),
      causationId: randomUUID(),
    };
    const message =
      result === 'approved'
        ? buildEnvelope({
            ...envelope,
            type: MESSAGE_TYPES.PAYMENT_APPROVED,
            payload: {
              reservationId,
              chargeId: randomUUID(),
              providerChargeId: 'proveedor-1',
            },
          })
        : buildEnvelope({
            ...envelope,
            type: MESSAGE_TYPES.PAYMENT_REJECTED,
            payload: {
              reservationId,
              chargeId: randomUUID(),
              reason: 'gateway_error',
            },
          });
    const effects = await db
      .transaction()
      .execute((trx) => app!.get(PaymentResultHandler).handle(trx, message));
    await effects();
  }

  async function makeExpired(id: string) {
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', id)
      .execute();
  }

  async function confirm(reservation: { id: string; userId: string }) {
    await pay(reservation);
    await paymentResult(reservation.id, 'approved');
  }

  it('concede exactamente el tope a diez pedidos simultáneos de la misma IP', async () => {
    const clientKey = newClientKey();
    const users = Array.from({ length: 10 }, () => randomUUID());
    const seats = freeSeats(10);
    const responses = await Promise.all(
      users.map((userId, index) => hold(clientKey, [seats[index]], userId)),
    );
    expect(responses.filter(({ status }) => status === 201)).toHaveLength(6);
    const rejected = responses.filter(({ status }) => status === 409);
    expect(rejected).toHaveLength(4);
    for (const { body } of rejected) expect(body).toEqual(limitError);
    expect(await seatStatuses(seats)).toEqual(
      expect.arrayContaining([{ status: 'available', reservation_id: null }]),
    );
    expect(
      (await seatStatuses(seats)).filter(({ status }) => status === 'held'),
    ).toHaveLength(6);

    await held(newClientKey(), 1);
  });

  it.each([
    [
      'soltar',
      async (r: { id: string; userId: string }) => {
        await server
          .delete(`/reservations/${r.id}`)
          .set(INTERNAL_USER_HEADER, r.userId)
          .expect(204);
      },
    ],
    [
      'vencer por barrido',
      async ({ id }: { id: string }) => {
        await makeExpired(id);
        // Hasta que pasa el barrido, el asiento tampoco está libre y sigue contando.
        await hold(await storedKey(id), freeSeats(1)).expect(409, limitError);
        expect(await app!.get(ExpirySweeper).runOnce()).toMatchObject({
          expired: 1,
        });
      },
    ],
    [
      '«Vencer reserva ya»',
      async (r: { id: string; userId: string }) => {
        await server
          .post(`/reservations/${r.id}/expire`)
          .set(INTERNAL_USER_HEADER, r.userId)
          .expect(200);
      },
    ],
    [
      'pago rechazado',
      async (r: { id: string; userId: string }) => {
        await pay(r);
        // Con el pago en curso todavía cuenta.
        await hold(await storedKey(r.id), freeSeats(1)).expect(409, limitError);
        await paymentResult(r.id, 'rejected');
      },
    ],
    [
      'compra de demo vencida',
      async (r: { id: string; userId: string }) => {
        await confirm(r);
        await db
          .updateTable('reservations')
          .set({ confirmed_at: sql<Date>`now() - interval '31 minutes'` })
          .where('id', '=', r.id)
          .execute();
        expect(await app!.get(DemoExpirySweeper).runOnce()).toMatchObject({
          expired: 1,
        });
      },
    ],
  ])('descuenta los asientos al %s', async (_case, free) => {
    const clientKey = newClientKey();
    const reservation = await held(clientKey, 6);
    await hold(clientKey, freeSeats(1)).expect(409, limitError);

    await free(reservation);

    await held(clientKey, 6);
    await hold(clientKey, freeSeats(1)).expect(409, limitError);
  });

  async function storedKey(id: string): Promise<string> {
    const row = await db
      .selectFrom('reservations')
      .select('client_key')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return row.client_key!;
  }

  it('sigue contando una compra confirmada', async () => {
    const clientKey = newClientKey();
    const reservation = await held(clientKey, 6);
    await confirm(reservation);
    expect(
      await db
        .selectFrom('reservations')
        .select('status')
        .where('id', '=', reservation.id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: 'CONFIRMED' });
    await hold(clientKey, freeSeats(1)).expect(409, limitError);
  });

  it('rechaza el pedido completo si no cabe entero', async () => {
    const clientKey = newClientKey();
    await held(clientKey, 4);
    const userId = randomUUID();
    const seats = freeSeats(3);

    await hold(clientKey, seats, userId).expect(409, limitError);

    expect(await storedReservations(userId)).toEqual([]);
    expect(await seatStatuses(seats)).toEqual(
      Array(3).fill({ status: 'available', reservation_id: null }),
    );
    await hold(clientKey, seats.slice(0, 2), userId).expect(201);
    expect(await storedReservations(userId)).toEqual([
      { id: expect.any(String), client_key: clientKey },
    ]);
  });

  it('antepone la retención activa del comprador al tope', async () => {
    const clientKey = newClientKey();
    const reservation = await held(clientKey, 6);

    await hold(clientKey, freeSeats(1), reservation.userId).expect(409, {
      error: {
        code: 'active_hold_exists',
        message: ERROR_CODES.active_hold_exists.message,
        reservationId: reservation.id,
      },
    });
  });

  it('con el tope encendido exige la clave de cliente', async () => {
    const userId = randomUUID();
    await hold(undefined, freeSeats(1), userId).expect(400, {
      error: {
        code: 'invalid_request',
        message: ERROR_CODES.invalid_request.message,
      },
    });
    expect(await storedReservations(userId)).toEqual([]);
  });

  it('si no obtiene el turno de la IP, no culpa a los asientos', async () => {
    const clientKey = newClientKey();
    const seats = freeSeats(2);
    await db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${clientKey}, 0))`.execute(
        trx,
      );
      await hold(clientKey, seats).expect(503, {
        error: {
          code: 'reservations_unavailable',
          message: ERROR_CODES.reservations_unavailable.message,
        },
      });
    });
    expect(await seatStatuses(seats)).toEqual(
      Array(2).fill({ status: 'available', reservation_id: null }),
    );
  });

  it('no escribe la clave de cliente en los logs', async () => {
    const clientKey = newClientKey();
    mockLogLines.length = 0;
    await held(clientKey, 6);
    await hold(clientKey, freeSeats(1)).expect(409, limitError);
    await hold(clientKey.toUpperCase(), freeSeats(1)).expect(400);
    expect(mockLogLines.length).toBeGreaterThan(0);
    expect(mockLogLines.join('').toLowerCase()).not.toContain(clientKey);
  });

  it('con el tope apagado no limita ni guarda la clave', async () => {
    const open = await createReservas();
    try {
      await open.listen(0, '127.0.0.1');
      const gateway = request(open.getHttpServer());
      const clientKey = newClientKey();
      await held(clientKey, 6);
      for (const sent of [clientKey, undefined]) {
        const userId = randomUUID();
        await gateway
          .post('/reservations')
          .set(INTERNAL_USER_HEADER, userId)
          .send({
            eventId: galaId,
            seatIds: freeSeats(1),
            buyer,
            event,
            clientKey: sent,
          })
          .expect(201);
        expect(await storedReservations(userId)).toEqual([
          { id: expect.any(String), client_key: null },
        ]);
      }
    } finally {
      await open.close();
    }
  });
});
