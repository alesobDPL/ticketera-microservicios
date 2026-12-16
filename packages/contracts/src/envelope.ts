import { z } from 'zod';

// El primer mensaje de una cadena usa causationId = correlationId.
export const MessageEnvelopeSchema = z.object({
  messageId: z.uuid(),
  correlationId: z.uuid(),
  causationId: z.uuid(),
  occurredAt: z.iso.datetime({ offset: true }),
  type: z.string().min(1),
});

export function envelopeSchema<
  TType extends string,
  TPayload extends z.ZodType,
>(type: TType, payload: TPayload) {
  return MessageEnvelopeSchema.extend({ type: z.literal(type), payload });
}

export type MessageEnvelope<TType extends string, TPayload> = {
  messageId: string;
  correlationId: string;
  causationId: string;
  occurredAt: string;
  type: TType;
  payload: TPayload;
};
