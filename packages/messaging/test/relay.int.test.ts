import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, getContainerRuntimeClient, type StartedTestContainer, Wait } from 'testcontainers';
import { connect, type ConfirmChannel } from 'amqplib';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import pino from 'pino';
import {
  assertTopology, buildEnvelope, createAmqpConnection, createMessagingTables,
  type MessagingDatabase, OutboxRelay, writeOutbox,
} from '../src';

jest.setTimeout(120_000);

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Puerto de prueba no disponible');
    return address.port;
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  }
}

describe('Relé del outbox', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let db: Kysely<MessagingDatabase>;
  let connection: ReturnType<typeof createAmqpConnection>;
  let url: string;
  const log = jest.fn();
  const logger = pino({ level: 'warn' }, { write: log });
  const type = MESSAGE_TYPES.PAYMENTS_CHARGE;
  const queue = 'pagos.commands';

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
      .withAutoRemove(false)
      .withExposedPorts(15672, { container: 5672, host: await freePort() }).start();
    url = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    connection = createAmqpConnection({ url, logger });
    await connection.connect({ timeout: 5_000 });
  }, 240_000);

  afterAll(async () => {
    await Promise.all([connection?.close(), db?.destroy()]);
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  async function withTopology<T>(read: (channel: ConfirmChannel) => Promise<T>): Promise<T> {
    const broker = await connect(url);
    try {
      const channel = await broker.createConfirmChannel();
      await assertTopology(channel, { service: 'pagos', queue: 'commands', bindings: [type], prefetch: 1 });
      return await read(channel);
    } finally {
      await broker.close();
    }
  }

  async function addMessage() {
    const envelope = buildEnvelope({
      type, correlationId: randomUUID(),
      payload: { reservationId: randomUUID(), userId: randomUUID(), amount: 1000, demoFault: 'none' },
    });
    await db.transaction().execute((trx) => writeOutbox(trx, envelope));
    return envelope;
  }

  function makeRelay(manager = connection) {
    return new OutboxRelay({ db, connection: manager, logger, intervalMs: 500, batchSize: 100 });
  }

  it('reintenta la publicación una vez que vuelve RabbitMQ y conserva el sobre y las cabeceras', async () => {
    await withTopology(async (channel) => { await channel.purgeQueue(queue); });
    const envelope = await addMessage();
    const relay = makeRelay();
    const { container } = await getContainerRuntimeClient();
    const broker = container.getById(rabbit.getId());
    const disconnected = once(connection, 'disconnect');
    try {
      await container.stop(broker, { timeout: 10_000 });
      await disconnected;
      log.mockClear();
      await relay.runOnce();

      const pending = await db.selectFrom('outbox').selectAll()
        .where('id', '=', envelope.messageId).executeTakeFirstOrThrow();
      expect(pending.published_at).toBeNull();
      expect(pending.attempts).toBeGreaterThanOrEqual(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('"level":40'));
    } finally {
      await Promise.all([
        connection.connect({ timeout: 90_000 }),
        container.start(broker),
      ]);
    }
    await relay.runOnce();
    await relay.runOnce();

    const row = await db.selectFrom('outbox').selectAll()
      .where('id', '=', envelope.messageId).executeTakeFirstOrThrow();
    expect(row.published_at).toBeInstanceOf(Date);
    await withTopology(async (channel) => {
      const message = await channel.get(queue, { noAck: true });
      expect(message).toMatchObject({ properties: {
        messageId: row.id, type, contentType: 'application/json', deliveryMode: 2,
        headers: { 'message-id': row.id, type, 'x-correlation-id': envelope.correlationId },
      } });
      if (!message) throw new Error('La cola no recibió el mensaje');
      expect(JSON.parse(message.content.toString())).toEqual(envelope);
      expect(await channel.get(queue, { noAck: true })).toBe(false);
    });
  });

  it('publica una sola copia de la fila cuando corren dos relés en paralelo', async () => {
    await withTopology(async (channel) => { await channel.purgeQueue(queue); });
    const envelope = await addMessage();
    const secondConnection = createAmqpConnection({ url, logger });
    try {
      await secondConnection.connect({ timeout: 5_000 });
      await Promise.all([makeRelay().runOnce(), makeRelay(secondConnection).runOnce()]);
      await withTopology(async (channel) => {
        expect(await channel.get(queue, { noAck: true })).toMatchObject({
          properties: { messageId: envelope.messageId },
        });
        expect(await channel.get(queue, { noAck: true })).toBe(false);
      });
    } finally {
      await secondConnection.close();
    }
  });
});
