import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RabbitMQContainer,
  type StartedRabbitMQContainer,
} from '@testcontainers/rabbitmq';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import {
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_HEADER,
  ReservationResponseSchema,
} from '@ticketera/contracts';
import { SERVICE_METRICS, type ServiceMetrics } from '@ticketera/observability';
import { connect, type ChannelModel } from 'amqplib';
import { sql } from 'kysely';
import request from 'supertest';
import { readConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { ExpirySweeper } from '../src/sweep/expiry.sweeper';

jest.setTimeout(120_000);

const galaId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';

describe('Métricas de reservas', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;
  let db: ReservasDatabase;
  let metrics: ServiceMetrics;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    rabbit = await new RabbitMQContainer(
      'rabbitmq:4-management-alpine',
    ).start();
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        REDIS_URL: redis.getConnectionUrl(),
        RABBITMQ_URL: rabbit.getAmqpUrl(),
        SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
        SWEEP_ENABLED: 'false',
        OUTBOX_RELAY_ENABLED: 'false',
        LOG_LEVEL: 'silent',
      }),
    );
    await app.init();
    server = request(app.getHttpServer());
    db = app.get(ReservasDatabase);
    metrics = app.get<ServiceMetrics>(SERVICE_METRICS);
  }, 240_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([rabbit?.stop(), redis?.stop(), postgres?.stop()]);
    }
  });

  async function hold(seatId: string) {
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

  async function body() {
    return (await metrics.render()).body;
  }

  async function activeHolds() {
    const text = await body();
    const value = (status: string) => {
      const line = text
        .split('\n')
        .find(
          (row) =>
            row.startsWith('ticketera_active_holds{') &&
            row.includes(`status="${status}"`),
        );
      return line === undefined ? undefined : Number(line.split(' ').at(-1));
    };
    return { held: value('HELD'), pending: value('PAYMENT_PENDING') };
  }

  // `checkQueue` sobre una cola que aún no existe da 404 y RabbitMQ cierra ese canal:
  // cada intento usa uno propio.
  async function waitForConsumer(
    broker: ChannelModel,
    queue: string,
    deadline: number,
  ) {
    for (;;) {
      const channel = await broker.createChannel();
      // Sin oyente, el cierre por el 404 sería un error sin atender.
      channel.on('error', () => {});
      try {
        if ((await channel.checkQueue(queue)).consumerCount > 0) return;
      } catch (error) {
        if ((error as { code?: number }).code !== 404) throw error;
      } finally {
        // Tras el 404 ya está cerrado.
        await channel.close().catch(() => {});
      }
      if (Date.now() > deadline) throw new Error('Sin consumidor');
      await delay(50);
    }
  }

  it('publica las dos series en 0 sin reservas', async () => {
    expect(await activeHolds()).toEqual({ held: 0, pending: 0 });
  });

  it('sigue la retención, el pago y la liberación', async () => {
    const paying = await hold('A1');
    expect(await activeHolds()).toEqual({ held: 1, pending: 0 });

    await server
      .post(`/reservations/${paying.id}/pay`)
      .set(INTERNAL_USER_HEADER, paying.userId)
      .set(IDEMPOTENCY_KEY_HEADER, randomUUID())
      .send({ demoFault: 'none' })
      .expect(202);
    expect(await activeHolds()).toEqual({ held: 0, pending: 1 });

    const released = await hold('A2');
    expect(await activeHolds()).toEqual({ held: 1, pending: 1 });
    await server
      .delete(`/reservations/${released.id}`)
      .set(INTERNAL_USER_HEADER, released.userId)
      .expect(204);
    expect(await activeHolds()).toEqual({ held: 0, pending: 1 });

    const expired = await hold('A3');
    await db
      .updateTable('reservations')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('id', 'in', [paying.id, expired.id])
      .execute();
    expect(await app!.get(ExpirySweeper).runOnce()).toMatchObject({
      expired: 2,
    });
    expect(await activeHolds()).toEqual({ held: 0, pending: 0 });
  });

  it('cuenta los pedidos por patrón de ruta, sin ids ni salud', async () => {
    const { id, userId } = await hold('A4');
    await server
      .get(`/reservations/${id}`)
      .set(INTERNAL_USER_HEADER, userId)
      .expect(200);
    await server.get('/health/live').expect(200);

    const text = await body();
    expect(text).toMatch(
      /http_request_duration_seconds_count\{[^}]*route="\/reservations\/:id"[^}]*\} 1\n/,
    );
    expect(text).toContain('service="reservas"');
    expect(text).not.toContain(id);
    expect(text).not.toContain('/health/');
  });

  it('cuenta el resultado de los mensajes consumidos', async () => {
    const broker = await connect(rabbit!.getAmqpUrl());
    try {
      const deadline = Date.now() + 20_000;
      // La cola ya existe cuando el consumidor de la aplicación está listo.
      await waitForConsumer(broker, 'reservas.events', deadline);
      const channel = await broker.createConfirmChannel();
      channel.sendToQueue('reservas.events', Buffer.from('no es JSON'));
      await channel.waitForConfirms();

      const counted =
        /ticketera_messages_total\{(?=[^}]*queue="reservas\.events")(?=[^}]*type="unknown")(?=[^}]*outcome="invalid")[^}]*\} 1\n/;
      let text = await body();
      while (!counted.test(text) && Date.now() < deadline) {
        await delay(50);
        text = await body();
      }
      expect(text).toMatch(counted);
    } finally {
      await broker.close();
    }
  });

  // Va al final: deja la aplicación sin base de datos.
  it('con PostgreSQL detenido entrega el resto sin las retenciones activas', async () => {
    await postgres?.stop();
    postgres = undefined;

    const text = await body();

    expect(text).not.toContain('ticketera_active_holds');
    expect(text).toContain('http_request_duration_seconds_count');
  });
});
