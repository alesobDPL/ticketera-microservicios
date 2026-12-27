import { randomUUID } from 'node:crypto';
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
  INTERNAL_USER_EMAIL_HEADER,
  MESSAGE_TYPES,
} from '@ticketera/contracts';
import { assertTopology, buildEnvelope } from '@ticketera/messaging';
import { SERVICE_METRICS, type ServiceMetrics } from '@ticketera/observability';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';

jest.setTimeout(240_000);

const email = 'metricas@demo.local';

describe('Métricas de entradas-avisos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
  let app: NestExpressApplication | undefined;
  let broker: ChannelModel | undefined;
  let publisher: ConfirmChannel;
  let url: string;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    rabbit = await new RabbitMQContainer(
      'rabbitmq:4-management-alpine',
    ).start();
    const amqpUrl = rabbit.getAmqpUrl();

    // La cola existe antes de publicar, aunque el consumidor aún no esté listo.
    broker = await connect(amqpUrl);
    publisher = await broker.createConfirmChannel();
    await assertTopology(publisher, {
      service: 'entradas-avisos',
      queue: 'events',
      bindings: [
        MESSAGE_TYPES.RESERVATION_CONFIRMED,
        MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED,
      ],
      prefetch: 10,
    });

    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: amqpUrl,
        SMTP_URL: 'smtp://127.0.0.1:1',
        TICKET_HMAC_SECRET: 'x'.repeat(32),
        LOG_LEVEL: 'silent',
      }),
    );
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  }, 240_000);

  afterAll(async () => {
    try {
      await broker?.close();
    } finally {
      await app?.close();
      await Promise.all([rabbit?.stop(), postgres?.stop()]);
    }
  });

  async function sample(
    name: string,
    labels: Record<string, string>,
  ): Promise<number | undefined> {
    const metrics = app!.get<ServiceMetrics>(SERVICE_METRICS);
    const { body } = await metrics.render();
    const line = body
      .split('\n')
      .find(
        (candidate) =>
          candidate.startsWith(`${name}{`) &&
          Object.entries({ service: 'entradas-avisos', ...labels }).every(
            ([key, value]) => candidate.includes(`${key}="${value}"`),
          ),
      );
    return line === undefined ? undefined : Number(line.split(' ').at(-1));
  }

  async function eventually(
    read: () => Promise<boolean>,
    description: string,
  ): Promise<void> {
    const deadline = Date.now() + 30_000;
    do {
      if (await read()) return;
      await delay(25);
    } while (Date.now() < deadline);
    throw new Error(`Tiempo agotado al esperar ${description}`);
  }

  it('mide los pedidos HTTP por el patrón de la ruta y no expone /metrics en la API', async () => {
    const headers = { [INTERNAL_USER_EMAIL_HEADER]: email };
    const reservationId = randomUUID();
    expect((await fetch(new URL('/tickets', url), { headers })).status).toBe(
      200,
    );
    const preview = new URL(`/reservations/${reservationId}/email`, url);
    expect((await fetch(preview, { headers })).status).toBe(404);
    expect((await fetch(new URL('/metrics', url))).status).toBe(404);

    const counted = (route: string, statusCode: string) =>
      sample('http_request_duration_seconds_count', {
        route,
        status_code: statusCode,
      });
    await eventually(
      async () => (await counted('/tickets', '200')) === 1,
      'la lista medida',
    );
    await eventually(
      async () => (await counted('/reservations/:id/email', '404')) === 1,
      'el correo medido',
    );
    const metrics = app!.get<ServiceMetrics>(SERVICE_METRICS);
    expect((await metrics.render()).body).not.toContain(reservationId);
  });

  it('cuenta un mensaje procesado y su duplicado', async () => {
    const envelope = buildEnvelope({
      type: MESSAGE_TYPES.RESERVATION_CONFIRMED,
      correlationId: randomUUID(),
      payload: {
        reservationId: randomUUID(),
        buyer: { name: 'Compradora Demo', email },
        event: {
          id: randomUUID(),
          name: 'Gala de Verano',
          startsAt: '2028-01-22T23:00:00.000Z',
        },
        seats: [{ seatId: 'seat-0', label: 'F1' }],
        totalClp: 10_000,
        confirmedAt: new Date().toISOString(),
      },
    });
    const publish = async () => {
      publisher.publish(
        'ticketera',
        envelope.type,
        Buffer.from(JSON.stringify(envelope)),
        { persistent: true },
      );
      await publisher.waitForConfirms();
    };
    const messages = (outcome: string) =>
      sample('ticketera_messages_total', {
        queue: 'entradas-avisos.events',
        type: MESSAGE_TYPES.RESERVATION_CONFIRMED,
        outcome,
      });

    await publish();
    await eventually(
      async () => (await messages('processed')) === 1,
      'el mensaje procesado',
    );

    await publish();
    await eventually(
      async () => (await messages('duplicate')) === 1,
      'el mensaje duplicado',
    );
    expect(await messages('processed')).toBe(1);
  });
});
