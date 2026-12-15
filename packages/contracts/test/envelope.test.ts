import { z } from 'zod';
import { MessageEnvelopeSchema, envelopeSchema } from '../src';

const envelope = {
  messageId: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a12',
  correlationId: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11',
  causationId: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11',
  occurredAt: '2028-01-22T20:00:00-03:00',
  type: 'payments.charge',
};

test('acepta un sobre válido', () => {
  expect(MessageEnvelopeSchema.parse(envelope)).toEqual(envelope);
});

test('exige causationId', () => {
  expect(
    MessageEnvelopeSchema.safeParse({ ...envelope, causationId: undefined })
      .success,
  ).toBe(false);
});

test.each(['2028-01-22 20:00', '2028-01-22T20:00:00'])(
  'rechaza una fecha sin zona (%s)',
  (occurredAt) => {
    expect(
      MessageEnvelopeSchema.safeParse({ ...envelope, occurredAt }).success,
    ).toBe(false);
  },
);

test('valida el tipo literal y la carga del mensaje', () => {
  const schema = envelopeSchema(
    'payments.charge',
    z.object({ amount: z.number() }),
  );
  const message = { ...envelope, payload: { amount: 18000 } };

  expect(schema.parse(message)).toEqual(message);
  expect(schema.safeParse({ ...message, type: 'other' }).success).toBe(false);
  expect(
    schema.safeParse({ ...message, payload: { amount: '18000' } }).success,
  ).toBe(false);
});
