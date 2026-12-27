import { randomUUID } from 'node:crypto';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Channel, ConsumeMessage } from 'amqplib';
import {
  DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler,
} from 'kysely';
import pino from 'pino';
import {
  buildEnvelope, createIdempotentConsumer, type MessageOutcome, type MessagingDatabase, startMessaging,
} from '../src';

describe('Espera antes de reencolar', () => {
  const type = MESSAGE_TYPES.PAYMENTS_CHARGE;
  const logger = pino({ enabled: false });

  afterEach(() => { jest.useRealTimers(); });

  it.each([
    { redeliveries: undefined, waitMs: 500, requeue: true },
    { redeliveries: 1, waitMs: 1_000, requeue: true },
    { redeliveries: 2, waitMs: 2_000, requeue: true },
    { redeliveries: 4, waitMs: 0, requeue: false },
  ])('responde tras $waitMs ms con x-delivery-count=$redeliveries', async ({ redeliveries, waitMs, requeue }) => {
    jest.useFakeTimers();
    const envelope = buildEnvelope({
      type, correlationId: randomUUID(),
      payload: { reservationId: randomUUID(), userId: randomUUID(), amount: 1000, demoFault: 'none' },
    });
    const message = {
      content: Buffer.from(JSON.stringify(envelope)),
      properties: { headers: redeliveries === undefined ? {} : { 'x-delivery-count': redeliveries } },
    } as ConsumeMessage;
    const reject = jest.fn();
    const consume = jest.fn<void, [string, (message: ConsumeMessage) => void]>();
    const channel = {
      assertExchange: jest.fn(), assertQueue: jest.fn(), bindQueue: jest.fn(), prefetch: jest.fn(), consume, reject,
    } as unknown as Channel;
    const createChannel = jest.fn<ChannelWrapper, [{ setup(channel: Channel): Promise<void> }]>()
      .mockReturnValue({ on: jest.fn() } as unknown as ChannelWrapper);
    const connection = { createChannel } as unknown as AmqpConnectionManager;
    const execute = jest.fn().mockRejectedValue(new Error('Fallo transitorio'));
    const db = { transaction: () => ({ execute }) } as unknown as Kysely<MessagingDatabase>;
    createIdempotentConsumer({
      db, connection, logger, queue: { service: 'pagos', queue: 'commands', bindings: [type], prefetch: 1 },
      async handle() {},
    });
    await createChannel.mock.calls[0][0].setup(channel);
    consume.mock.calls[0][1](message);

    if (waitMs > 0) {
      await jest.advanceTimersByTimeAsync(waitMs - 1);
      expect(reject).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
    } else {
      await jest.advanceTimersByTimeAsync(0);
    }
    expect(reject).toHaveBeenCalledTimes(1);
    expect(reject).toHaveBeenCalledWith(message, requeue);
  });
});

describe('Resultado de cada entrega', () => {
  const type = MESSAGE_TYPES.PAYMENTS_CHARGE;
  const queue = { service: 'pagos', queue: 'commands', bindings: [type], prefetch: 1 };

  afterEach(() => { jest.useRealTimers(); });

  function delivery(body: unknown, redeliveries?: number): ConsumeMessage {
    return {
      content: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
      properties: { headers: redeliveries === undefined ? {} : { 'x-delivery-count': redeliveries } },
    } as ConsumeMessage;
  }

  function charge() {
    return buildEnvelope({
      type, correlationId: randomUUID(),
      payload: { reservationId: randomUUID(), userId: randomUUID(), amount: 1000, demoFault: 'none' },
    });
  }

  function fakeBroker() {
    const consume = jest.fn<void, [string, (message: ConsumeMessage) => void]>();
    const channel = {
      assertExchange: jest.fn(), assertQueue: jest.fn(), bindQueue: jest.fn(), prefetch: jest.fn(), consume,
      ack: jest.fn(), nack: jest.fn(), reject: jest.fn(),
    };
    const wrapper = { on: jest.fn(), close: jest.fn().mockResolvedValue(undefined) };
    const createChannel = jest.fn<ChannelWrapper, [{ setup(channel: Channel): Promise<void> }]>()
      .mockReturnValue(wrapper as unknown as ChannelWrapper);
    const connection = {
      createChannel, close: jest.fn().mockResolvedValue(undefined),
    } as unknown as AmqpConnectionManager;

    async function deliver(message: ConsumeMessage, consumerIndex = 0): Promise<void> {
      await createChannel.mock.calls[consumerIndex][0].setup(channel as unknown as Channel);
      consume.mock.calls[consume.mock.calls.length - 1][1](message);
      await jest.advanceTimersByTimeAsync(10_000);
    }

    return { channel, wrapper, connection, deliver };
  }

  const committed = (duplicate: boolean) => () => Promise.resolve({ duplicate });
  const failed = () => Promise.reject(new Error('Fallo transitorio'));
  const paths: Array<{
    outcome: MessageOutcome['outcome']; execute: () => Promise<unknown>; redeliveries?: number;
    body?: unknown; type: string; response: 'ack' | 'nack' | 'reject'; args: unknown[];
  }> = [
    { outcome: 'processed', execute: committed(false), type, response: 'ack', args: [] },
    { outcome: 'duplicate', execute: committed(true), type, response: 'ack', args: [] },
    { outcome: 'retried', execute: failed, type, response: 'reject', args: [true] },
    { outcome: 'dead_lettered', execute: failed, redeliveries: 4, type, response: 'reject', args: [false] },
    {
      outcome: 'invalid', execute: failed, body: { ...charge(), type: 'tipo.inventado' },
      type: 'unknown', response: 'nack', args: [false, false],
    },
  ];

  function consumerFor(
    broker: ReturnType<typeof fakeBroker>,
    execute: () => Promise<unknown>,
    onOutcome: (outcome: MessageOutcome) => void,
    logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock },
  ): void {
    const db = { transaction: () => ({ execute }) } as unknown as Kysely<MessagingDatabase>;
    createIdempotentConsumer({
      db, connection: broker.connection, logger, queue, onOutcome, async handle() {},
    });
  }

  const silentLogger = () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() });

  it.each(paths)('avisa una sola vez el resultado $outcome', async (path) => {
    jest.useFakeTimers();
    const broker = fakeBroker();
    const onOutcome = jest.fn();
    consumerFor(broker, path.execute, onOutcome, silentLogger());
    const message = delivery(path.body ?? charge(), path.redeliveries);

    await broker.deliver(message);

    expect(onOutcome.mock.calls).toEqual([[{ queue: 'pagos.commands', type: path.type, outcome: path.outcome }]]);
    expect(broker.channel[path.response].mock.calls).toEqual([[message, ...path.args]]);
  });

  it('un cuerpo que no es JSON sale como unknown', async () => {
    jest.useFakeTimers();
    const broker = fakeBroker();
    const onOutcome = jest.fn();
    consumerFor(broker, failed, onOutcome, silentLogger());

    await broker.deliver(delivery('{esto no es JSON'));

    expect(onOutcome.mock.calls).toEqual([[{ queue: 'pagos.commands', type: 'unknown', outcome: 'invalid' }]]);
  });

  it.each(paths)('un onOutcome que lanza no impide responder $outcome ni cierra el canal', async (path) => {
    jest.useFakeTimers();
    const broker = fakeBroker();
    const onOutcome = jest.fn(() => { throw new Error('Fallo al medir'); });
    const logger = silentLogger();
    consumerFor(broker, path.execute, onOutcome, logger);
    const message = delivery(path.body ?? charge(), path.redeliveries);

    await broker.deliver(message);

    expect(onOutcome).toHaveBeenCalledTimes(1);
    expect(broker.channel[path.response].mock.calls).toEqual([[message, ...path.args]]);
    expect(broker.wrapper.close).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ queue: 'pagos.commands' }), 'Falló el aviso del resultado del mensaje',
    );
  });

  it('startMessaging entrega onOutcome a los consumidores de una y de dos fases', async () => {
    jest.useFakeTimers();
    const broker = fakeBroker();
    const onOutcome = jest.fn();
    // Base sin filas: el consumidor de dos fases no encuentra el mensaje y llega a begin.
    const db = new Kysely<MessagingDatabase>({ dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (instance) => new PostgresIntrospector(instance),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    } });
    const handle = await startMessaging({
      db, connection: broker.connection, logger: silentLogger(), onOutcome,
      relay: { enabled: false, intervalMs: 1_000 },
      consumers: [
        { kind: 'idempotent', queue: { ...queue, queue: 'events' }, async handle() {} },
        {
          kind: 'two-phase', queue: { ...queue, queue: 'demo' },
          begin: () => Promise.resolve({ retry: new Error('Fallo transitorio') }),
          async finish() {},
        },
      ],
    });

    await broker.deliver(delivery('{'), 0);
    await broker.deliver(delivery(charge()), 1);

    expect(onOutcome.mock.calls).toEqual([
      [{ queue: 'pagos.events', type: 'unknown', outcome: 'invalid' }],
      [{ queue: 'pagos.demo', type, outcome: 'retried' }],
    ]);
    await handle.stop();
    await db.destroy();
  });
});
