import {
  MESSAGE_TYPES,
  MessageSchemas,
  PAYMENTS_CHARGE_DEMO_ROUTING_KEY,
  ReservationConfirmedPayloadSchema,
  ReservationDemoExpiredPayloadSchema,
  ReservationDemoExpiredSchema,
} from '../src';

const reservationId = 'c427a836-9eac-4db4-9814-bf1b75dea715';
const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const chargeId = 'f348325e-6e3e-438e-94bb-b53fd9bb91a6';
const refundId = 'd630ce34-91a4-431b-9868-f627f1984e14';
const chargePayload = {
  reservationId,
  userId: 'd630ce34-91a4-431b-9868-f627f1984e14',
  amount: 18000,
  demoFault: 'none',
};
const envelope = {
  messageId: '295f1909-ca74-465d-8b8a-46652df88164',
  correlationId: 'dab59e9d-56ed-4d97-9031-6928edafaad9',
  causationId: 'dab59e9d-56ed-4d97-9031-6928edafaad9',
  occurredAt: '2028-01-22T23:10:00.000Z',
};

const validMessages = [
  { type: 'payments.charge', payload: chargePayload },
  { type: 'payments.refund', payload: { reservationId } },
  {
    type: 'payment.approved',
    payload: { reservationId, chargeId, providerChargeId: 'provider-123' },
  },
  {
    type: 'payment.rejected',
    payload: { reservationId, chargeId, reason: 'gateway_error' },
  },
  { type: 'payment.refunded', payload: { reservationId, refundId } },
  {
    type: 'reservation.confirmed',
    payload: {
      reservationId,
      buyer: { name: 'Invitado', email: 'guest@demo.local' },
      event: { id: eventId, name: 'Gala de Verano', startsAt: '2028-01-22T20:00:00-03:00' },
      seats: [{ seatId: 'F1', label: 'F1' }],
      totalClp: 18000,
      confirmedAt: envelope.occurredAt,
    },
  },
  {
    type: 'reservation.cancelled',
    payload: { reservationId, eventId, reason: 'released' },
  },
  {
    type: 'reservation.expired',
    payload: { reservationId, eventId, reason: 'payment_expired' },
  },
  {
    type: 'reservation.demo_expired',
    payload: { reservationId },
  },
] as const;

test('el catálogo contiene los nueve tipos de F3, F4 y F5', () => {
  expect(Object.values(MESSAGE_TYPES).sort()).toEqual(
    validMessages.map(({ type }) => type).sort(),
  );
});

test('la clave de ruteo de los cobros de demo no es un tipo de mensaje', () => {
  expect(PAYMENTS_CHARGE_DEMO_ROUTING_KEY).toBe('payments.charge.demo');
  expect(Object.values(MESSAGE_TYPES)).not.toContain(PAYMENTS_CHARGE_DEMO_ROUTING_KEY);
  expect(Object.keys(MessageSchemas)).not.toContain(PAYMENTS_CHARGE_DEMO_ROUTING_KEY);
});

test.each([
  { type: 'payments.refund', payload: {} },
  { type: 'payments.refund', payload: { reservationId: 'invalid' } },
  { type: 'payment.refunded', payload: { refundId } },
  { type: 'payment.refunded', payload: { reservationId: 'invalid', refundId } },
  { type: 'payment.refunded', payload: { reservationId, refundId: 'invalid' } },
  { type: 'payment.refunded', payload: { reservationId } },
] as const)('rechaza un payload inválido de $type con $payload', (message) => {
  expect(MessageSchemas[message.type].safeParse({ ...envelope, ...message }).success).toBe(false);
});

test.each(validMessages)('acepta un sobre de $type', (message) => {
  const input = { ...envelope, ...message };
  expect(MessageSchemas[message.type].parse(input)).toEqual(input);
});

test('reservation.confirmed conserva su payload sin userId', () => {
  expect(ReservationConfirmedPayloadSchema.keyof().options).toEqual([
    'reservationId',
    'buyer',
    'event',
    'seats',
    'totalClp',
    'confirmedAt',
    'userId',
  ]);
});

test('reservation.confirmed acepta un payload de F5 sin userId', () => {
  const payload = {
    reservationId,
    buyer: { name: 'Invitado', email: 'guest@demo.local' },
    event: { id: eventId, name: 'Gala de Verano', startsAt: '2028-01-22T20:00:00-03:00' },
    seats: [{ seatId: 'F1', label: 'F1' }],
    totalClp: 18000,
    confirmedAt: envelope.occurredAt,
  };
  expect(ReservationConfirmedPayloadSchema.parse(payload)).toEqual(payload);
});

test('reservation.confirmed acepta userId cuando está presente como uuid', () => {
  const payload = {
    reservationId,
    buyer: { name: 'Invitado', email: 'guest@demo.local' },
    event: { id: eventId, name: 'Gala de Verano', startsAt: '2028-01-22T20:00:00-03:00' },
    seats: [{ seatId: 'F1', label: 'F1' }],
    totalClp: 18000,
    confirmedAt: envelope.occurredAt,
    userId: 'd630ce34-91a4-431b-9868-f627f1984e14',
  };
  expect(ReservationConfirmedPayloadSchema.parse(payload)).toEqual(payload);
});

test('reservation.confirmed rechaza un userId que no es uuid', () => {
  const payload = {
    reservationId,
    buyer: { name: 'Invitado', email: 'guest@demo.local' },
    event: { id: eventId, name: 'Gala de Verano', startsAt: '2028-01-22T20:00:00-03:00' },
    seats: [{ seatId: 'F1', label: 'F1' }],
    totalClp: 18000,
    confirmedAt: envelope.occurredAt,
    userId: 'no-es-un-uuid',
  };
  expect(ReservationConfirmedPayloadSchema.safeParse(payload).success).toBe(false);
});

test('exporta los esquemas de reservation.demo_expired', () => {
  expect(MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED).toBe('reservation.demo_expired');
  expect(ReservationDemoExpiredPayloadSchema.parse({ reservationId })).toEqual({ reservationId });
  expect(MessageSchemas['reservation.demo_expired']).toBe(ReservationDemoExpiredSchema);
});

test('reservation.demo_expired acepta userId cuando está presente como uuid', () => {
  const userId = 'd630ce34-91a4-431b-9868-f627f1984e14';
  expect(ReservationDemoExpiredPayloadSchema.parse({ reservationId, userId })).toEqual({
    reservationId,
    userId,
  });
});

test('reservation.demo_expired rechaza un userId que no es uuid', () => {
  expect(
    ReservationDemoExpiredPayloadSchema.safeParse({
      reservationId,
      userId: 'no-es-un-uuid',
    }).success,
  ).toBe(false);
});

test.each([{}, { reservationId: 'no-es-un-uuid' }])(
  'rechaza reservation.demo_expired con payload %j',
  (payload) => {
    expect(
      MessageSchemas['reservation.demo_expired'].safeParse({
        ...envelope,
        type: 'reservation.demo_expired',
        payload,
      }).success,
    ).toBe(false);
  },
);

test('rechaza un sobre con un tipo distinto al de su esquema', () => {
  const input = { ...envelope, type: 'payment.approved', payload: chargePayload };
  expect(MessageSchemas['payments.charge'].safeParse(input).success).toBe(false);
});

test('rechaza un payload de cobro sin demoFault', () => {
  const { reservationId, userId, amount } = chargePayload;
  const input = {
    ...envelope,
    type: 'payments.charge',
    payload: { reservationId, userId, amount },
  };
  expect(MessageSchemas['payments.charge'].safeParse(input).success).toBe(false);
});

test.each([-1, 18000.5])('rechaza un cobro con amount %s', (amount) => {
  const input = {
    ...envelope,
    type: 'payments.charge',
    payload: { ...chargePayload, amount },
  };
  expect(MessageSchemas['payments.charge'].safeParse(input).success).toBe(false);
});

test.each([
  { type: 'payment.rejected', payload: { reservationId, chargeId } },
  { type: 'reservation.cancelled', payload: { reservationId, eventId } },
  { type: 'reservation.expired', payload: { reservationId, eventId } },
] as const)('rechaza un reason desconocido en $type', ({ type, payload }) => {
  const input = { ...envelope, type, payload: { ...payload, reason: 'unknown' } };
  expect(MessageSchemas[type].safeParse(input).success).toBe(false);
});
