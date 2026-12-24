import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { MESSAGE_TYPES, type F3Message } from '@ticketera/contracts';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { connect, type ChannelModel, type ConfirmChannel, type GetMessage } from 'amqplib';
import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import { Pool } from 'pg';
import pino from 'pino';
import {
  buildEnvelope, createAmqpConnection, createIdempotentConsumer, createMessagingTables,
  createTwoPhaseConsumer, type MessagingDatabase, writeOutbox,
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

async function eventually<T>(read: () => T | Promise<T>, description: string): Promise<NonNullable<T>> {
  const deadline = Date.now() + 10_000;
  do {
    const result = await read();
    if (result) return result;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

describe('Consumidores idempotentes', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let db: Kysely<MessagingDatabase>;
  let observer: Kysely<MessagingDatabase>;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let connection: ReturnType<typeof createAmqpConnection>;
  let consumer: ReturnType<typeof createIdempotentConsumer> | undefined;
  const log = jest.fn<void, [string]>();
  const logger = pino({}, { write: log });
  const type = MESSAGE_TYPES.PAYMENTS_CHARGE;
  const queue = { service: 'pagos', queue: 'commands', bindings: [type], prefetch: 1 };

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' }).start();
    db = new Kysely({ dialect: new PostgresDialect({
      pool: new Pool({ connectionString: postgres.getConnectionUri() }),
    }) });
    observer = new Kysely({ dialect: new PostgresDialect({
      pool: new Pool({ connectionString: postgres.getConnectionUri() }),
    }) });
    await createMessagingTables(db);
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withWaitStrategy(Wait.forHttp('/api/health/checks/ready-to-serve-clients', 15672)
        .withBasicCredentials('guest', 'guest'))
      .withStartupTimeout(90_000)
      .withExposedPorts(15672, { container: 5672, host: await freePort() }).start();
    const url = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    broker = await connect(url);
    publisher = await broker.createConfirmChannel();
    connection = createAmqpConnection({ url, logger });
  }, 240_000);

  beforeEach(async () => {
    log.mockClear();
    await db.deleteFrom('processed_messages').execute();
    await db.deleteFrom('outbox').execute();
  });

  afterEach(async () => {
    await consumer?.close();
    consumer = undefined;
  });

  afterAll(async () => {
    await Promise.all([broker?.close(), connection?.close(), db?.destroy(), observer?.destroy()]);
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  function charge() {
    return buildEnvelope({
      type, correlationId: randomUUID(),
      payload: { reservationId: randomUUID(), userId: randomUUID(), amount: 1000, demoFault: 'none' },
    });
  }

  async function publish(body: object, count = 1): Promise<void> {
    await consumer?.waitForConnect();
    for (let index = 0; index < count; index += 1) {
      publisher.publish('ticketera', type, Buffer.from(JSON.stringify(body)), { persistent: true });
    }
    await publisher.waitForConfirms();
  }

  async function deadLetter(): Promise<GetMessage> {
    const message = await eventually(() => publisher.get('pagos.dlq', { noAck: true }), 'el mensaje en la DLQ');
    if (!message) throw new Error('La DLQ está vacía');
    return message;
  }

  function duplicateLogs(messageId: string) {
    return log.mock.calls.filter(([line]) =>
      line.includes('"level":30') && line.includes('duplicado ignorado') && line.includes(messageId));
  }

  it('ejecuta el handler una vez y registra el duplicado', async () => {
    const handle = jest.fn(async () => {});
    consumer = createIdempotentConsumer({ db, connection, queue, logger, handle });
    const envelope = charge();
    await publish(envelope, 2);

    await eventually(() => duplicateLogs(envelope.messageId).length, 'el registro de duplicado');
    expect(duplicateLogs(envelope.messageId)).toHaveLength(1);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledWith(expect.objectContaining({ isTransaction: true }), envelope);
    expect(await db.selectFrom('processed_messages').selectAll().execute()).toEqual([
      expect.objectContaining({ message_id: envelope.messageId, type }),
    ]);
  });

  it.each([
    { kind: 'idempotent', fails: false },
    { kind: 'idempotent', fails: true },
    { kind: 'two-phase', fails: false },
    { kind: 'two-phase', fails: true },
  ])('ejecuta el efecto de $kind después del commit una sola vez (falla=$fails)', async ({ kind, fails }) => {
    const envelope = charge();
    const response = buildEnvelope({
      type: MESSAGE_TYPES.PAYMENT_APPROVED, correlationId: envelope.correlationId,
      causationId: envelope.messageId,
      payload: { reservationId: envelope.payload.reservationId, chargeId: randomUUID(), providerChargeId: 'cargo-3' },
    });
    const observed = jest.fn();
    const effect = jest.fn(async () => {
      const mark = await observer.selectFrom('processed_messages').selectAll()
        .where('message_id', '=', envelope.messageId).executeTakeFirst();
      const row = await observer.selectFrom('outbox').selectAll()
        .where('id', '=', response.messageId).executeTakeFirst();
      observed(mark, row);
      if (fails) throw new Error('Fallo del efecto posterior al commit');
    });
    const persist = jest.fn(async (trx: Transaction<MessagingDatabase>, result: typeof response) => {
      await writeOutbox(trx, result);
      return effect;
    });
    const begin = jest.fn(async () => ({ done: response }));
    consumer = kind === 'idempotent'
      ? createIdempotentConsumer({ db, connection, queue, logger, handle: (trx) => persist(trx, response) })
      : createTwoPhaseConsumer({ db, connection, queue, logger, begin,
        finish: (trx, _message: F3Message, result) => persist(trx, result),
      });
    await publish(envelope, 2);

    await eventually(() => duplicateLogs(envelope.messageId).length, 'el registro de duplicado');
    expect(persist).toHaveBeenCalledTimes(1);
    expect(effect).toHaveBeenCalledTimes(1);
    expect(observed).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: envelope.messageId, type }),
      expect.objectContaining({ id: response.messageId, payload: response }),
    );
    expect(duplicateLogs(envelope.messageId)).toHaveLength(1);
    if (kind === 'two-phase') expect(begin).toHaveBeenCalledTimes(1);
    const warnings = log.mock.calls.filter(([line]) => line.includes('"level":40') && line.includes(envelope.messageId));
    expect(warnings).toHaveLength(fails ? 1 : 0);
    if (fails) expect(warnings[0][0]).toContain('Fallo del efecto posterior al commit');
    expect(await db.selectFrom('outbox').select('payload').execute()).toEqual([{ payload: response }]);
    expect(await db.selectFrom('processed_messages').select('message_id').execute()).toEqual([
      { message_id: envelope.messageId },
    ]);
  });

  it.each([
    ['payload inválido', { payload: { amount: -1 } }],
    ['tipo desconocido', { type: 'payment.unknown' }],
  ])('envía un mensaje con %s a la DLQ sin ejecutar el handler', async (_label, invalid) => {
    const handle = jest.fn(async () => {});
    consumer = createIdempotentConsumer({ db, connection, queue, logger, handle });
    const envelope = { ...charge(), ...invalid };
    await publish(envelope);

    expect(JSON.parse((await deadLetter()).content.toString())).toEqual(envelope);
    expect(handle).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"level":50'));
    expect(await db.selectFrom('processed_messages').selectAll().execute()).toEqual([]);
  });

  it('envía a la DLQ un mensaje que falla en cinco entregas', async () => {
    const handle = jest.fn(async () => { throw new Error('Fallo transitorio'); });
    consumer = createIdempotentConsumer({ db, connection, queue, logger, handle });
    const envelope = charge();
    await publish(envelope);

    expect(JSON.parse((await deadLetter()).content.toString())).toEqual(envelope);
    expect(handle).toHaveBeenCalledTimes(5);
    expect(log.mock.calls.filter(([line]) => line.includes('"level":40'))).toHaveLength(5);
  });

  it('revierte la marca y el outbox si el handler falla después de escribir y no confirma el mensaje', async () => {
    const envelope = charge();
    const response = buildEnvelope({
      type: MESSAGE_TYPES.PAYMENT_APPROVED, correlationId: envelope.correlationId,
      causationId: envelope.messageId,
      payload: { reservationId: envelope.payload.reservationId, chargeId: randomUUID(), providerChargeId: 'cargo-1' },
    });
    consumer = createIdempotentConsumer({ db, connection, queue, logger, async handle(trx) {
      await writeOutbox(trx, response);
      throw new Error('Revertir el resultado del cobro');
    } });
    await publish(envelope);

    expect(JSON.parse((await deadLetter()).content.toString())).toEqual(envelope);
    expect(await db.selectFrom('processed_messages').selectAll().execute()).toEqual([]);
    expect(await db.selectFrom('outbox').selectAll().execute()).toEqual([]);
  });

  it('reintenta begin y guarda la marca con el resultado de finish antes de ignorar un duplicado', async () => {
    const envelope = charge();
    const response = buildEnvelope({
      type: MESSAGE_TYPES.PAYMENT_APPROVED, correlationId: envelope.correlationId,
      causationId: envelope.messageId,
      payload: { reservationId: envelope.payload.reservationId, chargeId: randomUUID(), providerChargeId: 'cargo-2' },
    });
    const begin = jest.fn(async (): Promise<{ done: typeof response } | { retry: true }> => ({ done: response }))
      .mockResolvedValueOnce({ retry: true });
    const finished = jest.fn();
    consumer = createTwoPhaseConsumer({ db, connection, queue, logger, begin, async finish(trx, message, result) {
      const mark = await trx.selectFrom('processed_messages').selectAll()
        .where('message_id', '=', message.messageId).executeTakeFirstOrThrow();
      expect(mark.type).toBe(type);
      await writeOutbox(trx, result);
      finished();
    } });
    await publish(envelope);
    await eventually(() => finished.mock.calls.length, 'la segunda fase');
    await publish(envelope);

    await eventually(() => duplicateLogs(envelope.messageId).length, 'el duplicado en dos fases');
    expect(begin).toHaveBeenCalledTimes(2);
    expect(begin).toHaveBeenNthCalledWith(1, envelope);
    expect(begin).toHaveBeenNthCalledWith(2, envelope);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(await db.selectFrom('outbox').select('payload').execute()).toEqual([{ payload: response }]);
  });
});
