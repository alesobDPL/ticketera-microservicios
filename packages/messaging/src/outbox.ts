import type { MessageEnvelope } from '@ticketera/contracts';
import type { Transaction } from 'kysely';
import type { MessagingDatabase } from './schema';

export async function writeOutbox(
  trx: Transaction<MessagingDatabase>,
  envelope: MessageEnvelope<string, unknown>,
  options?: { routingKey?: string },
): Promise<void> {
  await trx.insertInto('outbox').values({
    id: envelope.messageId,
    type: envelope.type,
    routing_key: options?.routingKey ?? envelope.type,
    payload: envelope,
  }).execute();
}
