import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, getContainerRuntimeClient, type StartedTestContainer, Wait } from 'testcontainers';
import { connect, type ConfirmChannel } from 'amqplib';
import type { ChannelWrapper } from 'amqp-connection-manager';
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
  const logger = pino({}, { write: log });
  const queries: string[] = [];
  const type = MESSAGE_TYPES.PAYMENTS_CHARGE;
  const queue = 'pagos.commands';

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' }).start();
    db = new Kysely({ dialect: new PostgresDialect({
      pool: new Pool({ connectionString: postgres.getConnectionUri() }),
    }), log(event) {
      if (event.level === 'query') queries.push(event.query.sql);
    } });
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

  beforeEach(async () => {
    await db.deleteFrom('outbox').execute();
    await withTopology(async (channel) => { await channel.purgeQueue(queue); });
    log.mockClear();
    queries.length = 0;
  });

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
    return new OutboxRelay({ db, connection: manager, logger, intervalMs: 500 });
  }

  function relayWithPublisher() {
    const createChannel = jest.spyOn(connection, 'createChannel');
    try {
      const relay = makeRelay();
      const publisher = createChannel.mock.results[0].value as ChannelWrapper;
      return { relay, publisher };
    } finally {
      createChannel.mockRestore();
    }
  }

  it('publica tres filas en una transacción y un solo UPDATE con los logs de las confirmaciones', async () => {
    const envelopes = await Promise.all([addMessage(), addMessage(), addMessage()]);
    const { relay, publisher } = relayWithPublisher();
    try {
      await publisher.waitForConnect();
      queries.length = 0;
      await relay.runOnce();
      expect(queries.filter((query) => query === 'begin')).toHaveLength(1);
      expect(queries.filter((query) => query === 'commit')).toHaveLength(1);
      expect(queries.filter((query) => query.startsWith('update "outbox"'))).toHaveLength(1);
      expect(queries.filter((query) => query.includes('for update skip locked'))).toHaveLength(1);
      const rows = await db.selectFrom('outbox').selectAll().execute();
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(row.published_at).toBeInstanceOf(Date);
        expect(row.attempts).toBe(0);
      }
      const publications = log.mock.calls.map(([line]) => JSON.parse(line))
        .filter((entry) => entry.msg === 'Mensaje publicado');
      expect(publications).toHaveLength(3);
      for (const envelope of envelopes) {
        expect(publications).toContainEqual(expect.objectContaining({
          level: 30, messageId: envelope.messageId, type: envelope.type,
          correlationId: envelope.correlationId, reservationId: envelope.payload.reservationId,
        }));
      }
      await withTopology(async (channel) => {
        const messages = await Promise.all(envelopes.map(() => channel.get(queue, { noAck: true })));
        expect(messages.map((message) => message && message.properties.messageId))
          .toEqual(expect.arrayContaining(envelopes.map((envelope) => envelope.messageId)));
        expect(await channel.get(queue, { noAck: true })).toBe(false);
      });
    } finally {
      await publisher.close();
    }
  });

  it('publica concurrentemente la tanda y suma intentos solo al confirm rechazado', async () => {
    const failed = await addMessage();
    const succeeded = await Promise.all([addMessage(), addMessage()]);
    const { relay, publisher } = relayWithPublisher();
    const publish = publisher.publish.bind(publisher);
    let pending = 0;
    let maxPending = 0;
    jest.spyOn(publisher, 'publish').mockImplementation(async (exchange, routingKey, content, options) => {
      pending += 1;
      maxPending = Math.max(maxPending, pending);
      try {
        await delay(50);
        if (options?.messageId === failed.messageId) throw new Error('Confirm rechazado');
        return await publish(exchange, routingKey, content, options);
      } finally {
        pending -= 1;
      }
    });
    try {
      await publisher.waitForConnect();
      await relay.runOnce();
      expect(maxPending).toBe(3);
      const rows = await db.selectFrom('outbox').selectAll().execute();
      expect(rows).toHaveLength(3);
      expect(rows).toContainEqual(expect.objectContaining({
        id: failed.messageId, attempts: 1, published_at: null,
      }));
      for (const envelope of succeeded) {
        expect(rows).toContainEqual(expect.objectContaining({
          id: envelope.messageId, attempts: 0, published_at: expect.any(Date),
        }));
      }
    } finally {
      await publisher.close();
    }
  });

  it('aparta una fila al décimo fallo y vuelve a seleccionarla si se reinician sus intentos', async () => {
    const envelope = await addMessage();
    await db.updateTable('outbox').set({ attempts: 9 }).where('id', '=', envelope.messageId).execute();
    const { relay, publisher } = relayWithPublisher();
    const publish = publisher.publish.bind(publisher);
    const confirm = jest.spyOn(publisher, 'publish').mockImplementationOnce(async () => {
      throw new Error('Confirm rechazado');
    });
    try {
      await publisher.waitForConnect();
      await relay.runOnce();
      expect(await db.selectFrom('outbox').selectAll().executeTakeFirstOrThrow()).toMatchObject({
        id: envelope.messageId, attempts: 10, published_at: null,
      });
      expect(log.mock.calls.map(([line]) => JSON.parse(line))).toContainEqual(expect.objectContaining({
        level: 50, msg: 'Mensaje del outbox apartado', messageId: envelope.messageId,
      }));
      await relay.runOnce();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(await db.selectFrom('outbox').selectAll().executeTakeFirstOrThrow()).toMatchObject({
        id: envelope.messageId, attempts: 10, published_at: null,
      });
      await db.updateTable('outbox').set({ attempts: 0 }).where('id', '=', envelope.messageId).execute();
      confirm.mockImplementation(async (exchange, routingKey, content, options) =>
        publish(exchange, routingKey, content, options));
      await relay.runOnce();
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(await db.selectFrom('outbox').selectAll().executeTakeFirstOrThrow()).toMatchObject({
        id: envelope.messageId, attempts: 0, published_at: expect.any(Date),
      });
    } finally {
      await publisher.close();
    }
  });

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
      expect(pending.attempts).toBe(0);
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
