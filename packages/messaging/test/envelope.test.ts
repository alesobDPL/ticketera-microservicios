import { randomUUID } from 'node:crypto';
import { MESSAGE_TYPES, PaymentApprovedSchema } from '@ticketera/contracts';
import { buildEnvelope } from '../src';

describe('Sobre de mensajería', () => {
  const type = MESSAGE_TYPES.PAYMENT_APPROVED;
  const payload = {
    reservationId: randomUUID(),
    chargeId: randomUUID(),
    providerChargeId: 'cargo-123',
  };
  const correlationId = randomUUID();

  it('genera un UUID v4 distinto y una fecha ISO para cada mensaje', () => {
    const occurredAt = new Date('2026-12-17T12:34:56.000Z');
    jest.useFakeTimers({ now: occurredAt });
    try {
      const envelope = buildEnvelope({ type, payload, correlationId });
      expect(PaymentApprovedSchema.parse(envelope)).toEqual(envelope);
      expect(envelope).toEqual({
        messageId: expect.stringMatching(/^[0-9a-f-]{14}4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
        type,
        payload,
        correlationId,
        causationId: correlationId,
        occurredAt: occurredAt.toISOString(),
      });
      expect(buildEnvelope({ type, payload, correlationId }).messageId).not.toBe(envelope.messageId);
    } finally {
      jest.useRealTimers();
    }
  });

  it('conserva el id del mensaje que causó el sobre', () => {
    const causationId = randomUUID();
    expect(buildEnvelope({ type, payload, correlationId, causationId }).causationId).toBe(causationId);
  });
});
