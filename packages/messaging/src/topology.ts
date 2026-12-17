import type { Channel } from 'amqplib';

export const TICKETERA_EXCHANGE = 'ticketera';
export const DELIVERY_LIMIT = 5;

export interface TopologyOptions {
  service: string;
  queue: string;
  bindings: readonly string[];
  prefetch: number;
}

export async function assertTicketeraExchange(channel: Channel): Promise<void> {
  await channel.assertExchange(TICKETERA_EXCHANGE, 'topic', { durable: true });
}

export async function assertTopology(
  channel: Channel,
  { service, queue, bindings, prefetch }: TopologyOptions,
): Promise<void> {
  const queueName = `${service}.${queue}`;
  const deadLetterExchange = `${service}.dlx`;
  const deadLetterQueue = `${service}.dlq`;

  await assertTicketeraExchange(channel);
  await channel.assertExchange(deadLetterExchange, 'fanout', { durable: true });
  await channel.assertQueue(deadLetterQueue, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
  await channel.bindQueue(deadLetterQueue, deadLetterExchange, '');
  await channel.assertQueue(queueName, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-delivery-limit': DELIVERY_LIMIT,
      'x-dead-letter-exchange': deadLetterExchange,
    },
  });
  for (const binding of bindings) {
    await channel.bindQueue(queueName, TICKETERA_EXCHANGE, binding);
  }
  await channel.prefetch(prefetch);
}
