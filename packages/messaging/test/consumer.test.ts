import { randomUUID } from 'node:crypto';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Channel, ConsumeMessage } from 'amqplib';
import type { Kysely } from 'kysely';
import pino from 'pino';
import { buildEnvelope, createIdempotentConsumer, type MessagingDatabase } from '../src';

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
