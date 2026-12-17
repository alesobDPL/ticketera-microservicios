import { randomUUID } from 'node:crypto';
import type { F3Message, MessageEnvelope, MessageType } from '@ticketera/contracts';

export function buildEnvelope<TType extends MessageType>({
  type,
  payload,
  correlationId,
  causationId = correlationId,
}: {
  type: TType;
  payload: F3Message<TType>['payload'];
  correlationId: string;
  causationId?: string;
}): MessageEnvelope<TType, F3Message<TType>['payload']> {
  return {
    messageId: randomUUID(),
    correlationId,
    causationId,
    occurredAt: new Date().toISOString(),
    type,
    payload,
  };
}
