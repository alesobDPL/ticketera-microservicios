import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import { assertTopology, buildEnvelope, type TopologyOptions } from '@ticketera/messaging';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RabbitMQContainer,
  type StartedRabbitMQContainer,
} from '@testcontainers/rabbitmq';
import { connect, type ChannelModel, type ConfirmChannel, type GetMessage } from 'amqplib';
import { PinoLogger } from 'nestjs-pino';
import { readConfig } from '../src/config';
import { EntradasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { readableCode, signTicket } from '../src/tickets/ticket-code';

jest.setTimeout(240_000);

const QUEUE: TopologyOptions = {
  service: 'entradas-avisos',
  queue: 'events',
  bindings: [MESSAGE_TYPES.RESERVATION_CONFIRMED, MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED],
  prefetch: 10,
};
const DLQ = `${QUEUE.service}.dlq`;
const TICKET_HMAC_SECRET = 'x'.repeat(32);

type LogCall = [unknown, ...unknown[]];

async function eventually<T>(
  read: () => T | Promise<T>,
  description: string,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + 20_000;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

function confirmedEnvelope(reservationId: string, buyerEmail: string, seatCount: number) {
  return buildEnvelope({
    type: MESSAGE_TYPES.RESERVATION_CONFIRMED,
    correlationId: randomUUID(),
    payload: {
      reservationId,
      buyer: { name: 'Compradora Demo', email: buyerEmail },
      event: {
        id: randomUUID(),
        name: 'Gala de Verano',
        startsAt: '2028-01-22T23:00:00.000Z',
      },
      seats: Array.from({ length: seatCount }, (_, index) => ({
        seatId: `seat-${index}`,
        label: `F${index + 1}`,
      })),
      totalClp: 10_000 * seatCount,
      confirmedAt: new Date().toISOString(),
    },
  });
}

function demoExpiredEnvelope(reservationId: string) {
  return buildEnvelope({
    type: MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED,
    correlationId: randomUUID(),
    payload: { reservationId },
  });
}

describe('Consumidor de entradas-avisos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
  let app: NestExpressApplication;
  let db: EntradasDatabase;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  const infoCalls: LogCall[] = [];
  let infoSpy: jest.SpiedFunction<typeof PinoLogger.prototype.info>;
  let warnSpy: jest.SpiedFunction<typeof PinoLogger.prototype.warn>;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    rabbit = await new RabbitMQContainer('rabbitmq:4-management-alpine').start();
    const amqpUrl = rabbit.getAmqpUrl();

    const config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      RABBITMQ_URL: amqpUrl,
      SMTP_URL: 'smtp://127.0.0.1:1',
      TICKET_HMAC_SECRET,
      LOG_LEVEL: 'info',
    });
    app = await createApp(config);
    await app.init();
    db = app.get(EntradasDatabase);

    broker = await connect(amqpUrl);
    const setupChannel = await broker.createChannel();
    await assertTopology(setupChannel, QUEUE);
    await setupChannel.close();
    publisher = await broker.createConfirmChannel();
  }, 240_000);

  beforeEach(async () => {
    infoCalls.length = 0;
    infoSpy = jest
      .spyOn(PinoLogger.prototype, 'info')
      .mockImplementation((...args: unknown[]) => {
        infoCalls.push(args as LogCall);
      });
    warnSpy = jest.spyOn(PinoLogger.prototype, 'warn').mockImplementation(() => {});
    await db.deleteFrom('notifications').execute();
    await db.deleteFrom('tickets').execute();
    await db.deleteFrom('processed_messages').execute();
  });

  afterEach(() => {
    infoSpy.mockRestore();
    warnSpy.mockRestore();
  });

  afterAll(async () => {
    try {
      await Promise.all([publisher?.close(), broker?.close()]);
    } finally {
      await app?.close();
      await Promise.all([rabbit?.stop(), postgres?.stop()]);
    }
  });

  async function publish(envelope: { type: string; messageId: string }): Promise<void> {
    publisher.publish('ticketera', envelope.type, Buffer.from(JSON.stringify(envelope)), {
      persistent: true,
    });
    await publisher.waitForConfirms();
  }

  async function ticketsFor(reservationId: string) {
    return db.selectFrom('tickets').selectAll().where('reservation_id', '=', reservationId).execute();
  }

  async function notificationsFor(reservationId: string) {
    return db
      .selectFrom('notifications')
      .selectAll()
      .where('reservation_id', '=', reservationId)
      .execute();
  }

  async function deadLetter(): Promise<GetMessage> {
    const message = await eventually(() => publisher.get(DLQ, { noAck: true }), 'el mensaje en la DLQ');
    if (!message) throw new Error('La DLQ está vacía');
    return message;
  }

  it('emite una entrada firmada por asiento y un aviso pendiente al confirmar la reserva', async () => {
    const reservationId = randomUUID();
    const buyerEmail = 'compradora@demo.local';
    const envelope = confirmedEnvelope(reservationId, buyerEmail, 2);
    await publish(envelope);

    const tickets = await eventually(async () => {
      const rows = await ticketsFor(reservationId);
      return rows.length === 2 ? rows : undefined;
    }, 'las dos entradas emitidas');

    for (const row of tickets) {
      expect(row.owner_email).toBe(buyerEmail);
      expect(row.code).toBe(readableCode(row.id));
      expect(row.signature).toBe(signTicket(TICKET_HMAC_SECRET, row.id).signature);
      expect(row.demo_expired).toBe(false);
    }

    const notifications = await notificationsFor(reservationId);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ recipient: buyerEmail, status: 'PENDING' });
  });

  it('ignora un mensaje duplicado exacto sin duplicar entradas ni avisos', async () => {
    const reservationId = randomUUID();
    const buyerEmail = 'duplicado@demo.local';
    const envelope = confirmedEnvelope(reservationId, buyerEmail, 2);

    await publish(envelope);
    await eventually(async () => {
      const rows = await ticketsFor(reservationId);
      return rows.length === 2 ? rows : undefined;
    }, 'la primera entrega');

    await publish(envelope);

    await eventually(
      () =>
        infoCalls.some(
          ([context, message]) =>
            message === 'duplicado ignorado' &&
            typeof context === 'object' &&
            context !== null &&
            (context as Record<string, unknown>).messageId === envelope.messageId,
        ) || undefined,
      'el registro de duplicado',
    );

    expect(await ticketsFor(reservationId)).toHaveLength(2);
    expect(await notificationsFor(reservationId)).toHaveLength(1);
    expect(
      await db
        .selectFrom('processed_messages')
        .selectAll()
        .where('message_id', '=', envelope.messageId)
        .execute(),
    ).toHaveLength(1);
  });

  it('no duplica entradas ni avisos si llega otro messageId para la misma reserva', async () => {
    const reservationId = randomUUID();
    const buyerEmail = 'otro-mensaje@demo.local';
    const first = confirmedEnvelope(reservationId, buyerEmail, 2);
    await publish(first);
    await eventually(async () => {
      const rows = await ticketsFor(reservationId);
      return rows.length === 2 ? rows : undefined;
    }, 'la primera entrega');

    const second = confirmedEnvelope(reservationId, buyerEmail, 2);
    await publish(second);

    await eventually(async () => {
      const rows = await db
        .selectFrom('processed_messages')
        .selectAll()
        .where('message_id', 'in', [first.messageId, second.messageId])
        .execute();
      return rows.length === 2 ? rows : undefined;
    }, 'el registro de ambos mensajes');

    expect(await ticketsFor(reservationId)).toHaveLength(2);
    expect(await notificationsFor(reservationId)).toHaveLength(1);
  });

  it('marca las entradas como vencidas cuando la demo expira después de confirmar', async () => {
    const reservationId = randomUUID();
    const envelope = confirmedEnvelope(reservationId, 'demo-confirmada@demo.local', 2);
    await publish(envelope);
    await eventually(async () => {
      const rows = await ticketsFor(reservationId);
      return rows.length === 2 ? rows : undefined;
    }, 'las entradas emitidas');

    await publish(demoExpiredEnvelope(reservationId));

    const expired = await eventually(async () => {
      const rows = await ticketsFor(reservationId);
      return rows.length === 2 && rows.every((row) => row.demo_expired) ? rows : undefined;
    }, 'las entradas marcadas como vencidas');

    for (const row of expired) {
      expect(row.demo_expired).toBe(true);
      expect(row.demo_expired_at).toBeInstanceOf(Date);
    }
  });

  it('envía a la DLQ el vencimiento de demo cuando aún no hay entradas emitidas', async () => {
    const reservationId = randomUUID();
    const envelope = demoExpiredEnvelope(reservationId);
    await publish(envelope);

    const message = await deadLetter();
    expect(JSON.parse(message.content.toString())).toEqual(envelope);
    expect(await ticketsFor(reservationId)).toEqual([]);
  });

  it('vence las entradas si demo_expired llega 2 s antes que confirmed, sin usar la DLQ (N7)', async () => {
    await publisher.purgeQueue(DLQ);
    const reservationId = randomUUID();
    await publish(demoExpiredEnvelope(reservationId));
    await delay(2_000);
    await publish(confirmedEnvelope(reservationId, 'orden-invertido@demo.local', 2));

    await eventually(async () => {
      const rows = await ticketsFor(reservationId);
      return rows.length === 2 && rows.every((row) => row.demo_expired) ? rows : undefined;
    }, 'las entradas marcadas como vencidas');
    expect((await publisher.checkQueue(DLQ)).messageCount).toBe(0);
  });

  it('envía a la DLQ un mensaje con payload inválido sin crear filas', async () => {
    const invalid = {
      ...confirmedEnvelope(randomUUID(), 'invalido@demo.local', 1),
      payload: { foo: 'bar' },
    };
    await publish(invalid);

    const message = await deadLetter();
    expect(JSON.parse(message.content.toString())).toEqual(invalid);
    expect(await db.selectFrom('tickets').selectAll().execute()).toEqual([]);
    expect(await db.selectFrom('notifications').selectAll().execute()).toEqual([]);
  });

  it('no registra el correo del comprador ni el payload QR en los logs de nivel info', async () => {
    const reservationId = randomUUID();
    const buyerEmail = 'privacidad@demo.local';
    const envelope = confirmedEnvelope(reservationId, buyerEmail, 2);
    await publish(envelope);
    await eventually(async () => {
      const rows = await ticketsFor(reservationId);
      return rows.length === 2 ? rows : undefined;
    }, 'las entradas emitidas');

    await publish(demoExpiredEnvelope(reservationId));
    await eventually(async () => {
      const rows = await ticketsFor(reservationId);
      return rows.length === 2 && rows.every((row) => row.demo_expired) ? rows : undefined;
    }, 'las entradas marcadas como vencidas');

    const serialized = JSON.stringify(infoCalls);
    expect(serialized).not.toContain(buyerEmail);
    expect(serialized).not.toContain('TKT1.');
  });
});
