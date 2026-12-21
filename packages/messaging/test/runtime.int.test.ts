import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import pino from 'pino';
import {
  assertTopology, buildEnvelope, createAmqpConnection, createMessagingTables,
  startMessaging, type MessagingDatabase, type MessagingHandle, writeOutbox,
} from '../src';

jest.setTimeout(120_000);

async function eventually(ready: () => Promise<boolean>, description: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  do {
    if (await ready()) return;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

describe('Runtime de mensajería', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let db: Kysely<MessagingDatabase>;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let url: string;
  let runtime: MessagingHandle | undefined;
  const logger = pino({ level: 'silent' });
  const paymentsQueue = { service: 'pagos', queue: 'commands', bindings: [MESSAGE_TYPES.PAYMENTS_CHARGE], prefetch: 1 };
  const reservationsQueue = { service: 'reservas', queue: 'events', bindings: [MESSAGE_TYPES.PAYMENT_APPROVED], prefetch: 10 };

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' }).start();
    db = new Kysely({ dialect: new PostgresDialect({
      pool: new Pool({ connectionString: postgres.getConnectionUri() }),
    }) });
    await createMessagingTables(db);
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withWaitStrategy(Wait.forHttp('/api/health/checks/ready-to-serve-clients', 15672)
        .withBasicCredentials('guest', 'guest'))
      .withStartupTimeout(90_000)
      .withExposedPorts(15672, 5672).start();
    url = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    broker = await connect(url);
    publisher = await broker.createConfirmChannel();
    await assertTopology(publisher, paymentsQueue);
    await assertTopology(publisher, reservationsQueue);
  }, 240_000);

  afterEach(async () => {
    await runtime?.stop();
    runtime = undefined;
  });

  afterAll(async () => {
    await Promise.all([broker?.close(), db?.destroy()]);
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  it('arranca los consumidores de ambos tipos y el relé, y los cierra con la conexión', async () => {
    const connection = createAmqpConnection({ url, logger });
    try {
      const charge = buildEnvelope({
        type: MESSAGE_TYPES.PAYMENTS_CHARGE, correlationId: randomUUID(),
        payload: { reservationId: randomUUID(), userId: randomUUID(), amount: 1000, demoFault: 'none' },
      });
      const response = buildEnvelope({
        type: MESSAGE_TYPES.PAYMENT_APPROVED, correlationId: charge.correlationId, causationId: charge.messageId,
        payload: { reservationId: charge.payload.reservationId, chargeId: randomUUID(), providerChargeId: 'cargo-runtime' },
      });
      const handled = jest.fn();
      const finished = jest.fn();
      runtime = await startMessaging({
        db, connection, logger, relay: { enabled: true, intervalMs: 50 },
        consumers: [
          { kind: 'two-phase', queue: paymentsQueue,
            begin: async () => ({ done: response }),
            async finish(trx, message, result: typeof response) {
              await writeOutbox(trx, result);
              finished(message);
            },
          },
          { kind: 'idempotent', queue: reservationsQueue, async handle(_trx, message) {
            handled(message);
          } },
        ],
      });
      await db.transaction().execute((trx) => writeOutbox(trx, charge));
      await eventually(async () => {
        const rows = await db.selectFrom('outbox').selectAll().execute();
        const marks = await db.selectFrom('processed_messages').selectAll().execute();
        return rows.length === 2 && rows.every((row) => row.published_at !== null) && marks.length === 2;
      }, 'la publicación y el consumo de ambos mensajes');
      expect(finished).toHaveBeenCalledTimes(1);
      expect(finished).toHaveBeenCalledWith(charge);
      expect(handled).toHaveBeenCalledTimes(1);
      expect(handled).toHaveBeenCalledWith(response);
      expect((await publisher.checkQueue('pagos.commands')).consumerCount).toBe(1);
      expect((await publisher.checkQueue('reservas.events')).consumerCount).toBe(1);

      await runtime.stop();
      runtime = undefined;
      expect(connection.isConnected()).toBe(false);
      await eventually(async () => {
        const payments = await publisher.checkQueue('pagos.commands');
        const reservations = await publisher.checkQueue('reservas.events');
        return payments.consumerCount === 0 && reservations.consumerCount === 0;
      }, 'la baja de ambos consumidores en RabbitMQ');
    } finally {
      await connection.close();
    }
  });

  it('con conexión nula no arranca consumidores ni relé y puede cerrarse', async () => {
    const transaction = jest.spyOn(db, 'transaction');
    const handle = jest.fn(async () => {});
    try {
      runtime = await startMessaging({
        db, connection: null, logger, relay: { enabled: true, intervalMs: 10 },
        consumers: [{ kind: 'idempotent', queue: reservationsQueue, handle }],
      });
      await delay(50);
      await runtime.stop();
      runtime = undefined;
      expect(handle).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
    } finally {
      transaction.mockRestore();
    }
  });
});
