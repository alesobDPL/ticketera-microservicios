import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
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
  GenericContainer,
  getContainerRuntimeClient,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import { connect } from 'amqplib';
import {
  INTERNAL_USER_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  MESSAGE_TYPES,
  PaymentsChargeSchema,
  ReservationResponseSchema,
} from '@ticketera/contracts';
import { assertTopology } from '@ticketera/messaging';
import request from 'supertest';
import { readConfig, type ReservasConfig } from '../src/config';
import { ReservasDatabase } from '../src/db/database';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Puerto de prueba no disponible');
    return address.port;
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  }
}

describe('Salud de reservas', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let redis: StartedRedisContainer | undefined;
  let rabbit: StartedTestContainer;
  let rabbitUrl: string;
  let app: NestExpressApplication | undefined;
  let config: ReservasConfig;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new RedisContainer('redis:7-alpine').start();
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withExposedPorts(15672, { container: 5672, host: await freePort() })
      .withWaitStrategy(
        Wait.forHttp(
          '/api/health/checks/ready-to-serve-clients',
          15672,
        ).withBasicCredentials('guest', 'guest'),
      )
      .withStartupTimeout(90_000)
      .withAutoRemove(false)
      .start();
    rabbitUrl = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: redis.getConnectionUrl(),
      RABBITMQ_URL: rabbitUrl,
      OUTBOX_RELAY_INTERVAL_MS: '100',
      SEED_FILE: resolve(__dirname, '../../../infra/seed/catalog.json'),
      SWEEP_ENABLED: 'false',
      LOG_LEVEL: 'silent',
    });
  }, 240_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([redis?.stop(), postgres?.stop(), rabbit?.stop()]);
    }
  });

  it('detiene el arranque cuando el catálogo es inválido', async () => {
    await expect(
      createApp({ ...config, SEED_FILE: __filename }),
    ).rejects.toThrow('No se pudo leer el seed de catálogo');
  });

  async function ready(status: number) {
    const server = request(app!.getHttpServer());
    // Cubre la reconexión con esperas de hasta 30 s más el arranque del broker.
    const deadline = Date.now() + 150_000;
    do {
      const response = await server.get('/health/ready');
      if (response.status === status) return response;
      await delay(50);
    } while (Date.now() < deadline);
    throw new Error(`Readiness no devolvió ${status}`);
  }

  it('devuelve 200 con las tres dependencias, acepta reservas y pagos sin RabbitMQ y publica al volver', async () => {
    app = await createApp(config);
    await app.init();
    const server = request(app.getHttpServer());

    expect((await ready(200)).body.info).toEqual({
      postgres: { status: 'up' },
      redis: { status: 'up' },
      rabbitmq: { status: 'up' },
    });
    const broker = await connect(rabbitUrl);
    try {
      const channel = await broker.createChannel();
      await assertTopology(channel, {
        service: 'pagos',
        queue: 'commands',
        bindings: [MESSAGE_TYPES.PAYMENTS_CHARGE],
        prefetch: 1,
      });
    } finally {
      await broker.close();
    }

    const { container } = await getContainerRuntimeClient();
    const runtime = container.getById(rabbit.getId());
    let reservationId: string;
    const userId = randomUUID();
    const db = app.get(ReservasDatabase);
    await container.stop(runtime, { timeout: 10_000 });
    try {
      const down = await ready(503);
      expect(down.body.error.rabbitmq).toEqual({ status: 'down' });
      expect(down.body.info.postgres).toEqual({ status: 'up' });
      expect(down.body.info.redis).toEqual({ status: 'up' });
      await server.get('/health/live').expect(200);
      const { body } = await server
        .post('/reservations')
        .set(INTERNAL_USER_HEADER, userId)
        .send({
          eventId: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11',
          seatIds: ['F7'],
          buyer: { type: 'guest', name: 'Invitado', email: 'guest@demo.local' },
          event: {
            name: 'Gala de Verano',
            startsAt: '2028-01-22T23:00:00Z',
            priceClp: 18000,
          },
        })
        .expect(201);
      reservationId = ReservationResponseSchema.parse(body).reservation.id;
      await server
        .post(`/reservations/${reservationId}/pay`)
        .set(INTERNAL_USER_HEADER, userId)
        .set(IDEMPOTENCY_KEY_HEADER, randomUUID())
        .send({ demoFault: 'none' })
        .expect(202);
      expect(
        await db
          .selectFrom('outbox')
          .select(['type', 'published_at'])
          .execute(),
      ).toEqual([{ type: MESSAGE_TYPES.PAYMENTS_CHARGE, published_at: null }]);
    } finally {
      await container.start(runtime);
    }
    await ready(200);
    const deadline = Date.now() + 30_000;
    let row = await db
      .selectFrom('outbox')
      .selectAll()
      .executeTakeFirstOrThrow();
    while (!row.published_at && Date.now() < deadline) {
      await delay(50);
      row = await db.selectFrom('outbox').selectAll().executeTakeFirstOrThrow();
    }
    expect(row.published_at).toBeInstanceOf(Date);
    const restored = await connect(rabbitUrl);
    try {
      const channel = await restored.createChannel();
      const message = await channel.get('pagos.commands', { noAck: true });
      if (!message) throw new Error('No se publicó el cobro pendiente');
      expect(
        PaymentsChargeSchema.parse(JSON.parse(message.content.toString()))
          .payload.reservationId,
      ).toBe(reservationId!);
      expect(await channel.get('pagos.commands', { noAck: true })).toBe(false);
    } finally {
      await restored.close();
    }
    // Reiniciar el broker suma su arranque y esperas de reconexión de hasta 30 s.
  }, 300_000);

  it('devuelve 503 cuando Redis se detiene', async () => {
    const server = request(app!.getHttpServer());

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
