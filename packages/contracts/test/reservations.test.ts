import {
  ApiErrorSchema,
  CreateHoldRequestSchema,
  ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  InternalCreateHoldRequestSchema,
  InternalPayRequestSchema,
  RefundStatusSchema,
  ReservationSchema,
  ReservationStatusSchema,
} from '../src';

const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const sixSeats = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
const legacyReservation = {
  id: 'c427a836-9eac-4db4-9814-bf1b75dea715',
  eventId,
  status: 'HELD',
  seats: [{ seatId: 'F1', label: 'F1' }],
  totalClp: 18000,
  expiresAt: '2028-01-22T23:10:00.000Z',
  secondsLeft: 600,
};
const reservation = {
  ...legacyReservation,
  statusReason: null,
  paymentRejectionReason: null,
  refundStatus: null,
  confirmedAt: null,
};

test.each([
  { seatIds: [] },
  { seatIds: [...sixSeats, 'F7'] },
  { seatIds: ['F7', 'F7'] },
])('rechaza los asientos $seatIds', ({ seatIds }) => {
  expect(CreateHoldRequestSchema.safeParse({ eventId, seatIds }).success).toBe(
    false,
  );
});

test('acepta una solicitud con seis asientos distintos', () => {
  const request = { eventId, seatIds: sixSeats };
  expect(CreateHoldRequestSchema.parse(request)).toEqual(request);
});

test('valida los datos internos y conserva la restricción de asientos únicos', () => {
  const request = {
    eventId,
    seatIds: sixSeats,
    buyer: { type: 'guest', name: 'Invitado', email: 'guest@demo.local' },
    event: {
      name: 'Gala de Verano',
      startsAt: '2028-01-22T20:00:00-03:00',
      priceClp: 18000,
    },
  };
  expect(InternalCreateHoldRequestSchema.parse(request)).toEqual(request);
  expect(
    InternalCreateHoldRequestSchema.safeParse({
      ...request,
      seatIds: ['F7', 'F7'],
    }).success,
  ).toBe(false);
});

const internalHold = {
  eventId,
  seatIds: ['F1'],
  buyer: { type: 'guest', name: 'Invitado', email: 'guest@demo.local' },
  event: {
    name: 'Gala de Verano',
    startsAt: '2028-01-22T20:00:00-03:00',
    priceClp: 18000,
  },
};

test('el pedido interno admite la clave de cliente y el público la descarta', () => {
  const clientKey = 'ab01'.repeat(16);
  expect(
    InternalCreateHoldRequestSchema.parse({ ...internalHold, clientKey }),
  ).toEqual({ ...internalHold, clientKey });
  expect(
    CreateHoldRequestSchema.parse({ eventId, seatIds: ['F1'], clientKey }),
  ).toEqual({ eventId, seatIds: ['F1'] });
});

test.each(['', 'ab01', 'AB01'.repeat(16), 'zz01'.repeat(16), 'ab01'.repeat(17)])(
  'rechaza la clave de cliente %j',
  (clientKey) => {
    expect(
      InternalCreateHoldRequestSchema.safeParse({ ...internalHold, clientKey })
        .success,
    ).toBe(false);
  },
);

test.each([
  'HELD',
  'PAYMENT_PENDING',
  'CONFIRMED',
  'CANCELLED',
  'EXPIRED',
  'DEMO_EXPIRED',
])('acepta el estado %s', (status) => {
  expect(ReservationStatusSchema.parse(status)).toBe(status);
});

test('acepta una reserva válida', () => {
  expect(ReservationSchema.parse(reservation)).toEqual(reservation);
});

test('completa con null los campos de F3 y F4 ausentes en una reserva', () => {
  expect(ReservationSchema.parse(legacyReservation)).toEqual({
    ...legacyReservation,
    statusReason: null,
    paymentRejectionReason: null,
    refundStatus: null,
    confirmedAt: null,
  });
});

test.each(['requested', 'done'])('acepta el estado de reembolso %s', (refundStatus) => {
  expect(RefundStatusSchema.parse(refundStatus)).toBe(refundStatus);
  expect(ReservationSchema.parse({ ...reservation, refundStatus })).toEqual({
    ...reservation,
    refundStatus,
  });
});

test('rechaza un estado de reembolso desconocido', () => {
  expect(ReservationSchema.safeParse({ ...reservation, refundStatus: 'pending' }).success).toBe(false);
});

test('el enum de reembolso rechaza null', () => {
  expect(RefundStatusSchema.safeParse(null).success).toBe(false);
});

test.each([
  { statusReason: 'unknown' },
  { paymentRejectionReason: 'unknown' },
  { confirmedAt: '2028-01-22' },
])('rechaza los campos de F3 inválidos %j', (fields) => {
  expect(ReservationSchema.safeParse({ ...reservation, ...fields }).success).toBe(false);
});

test.each(['none', 'fail', 'slow'])('acepta el modo de falla %s', (demoFault) => {
  expect(InternalPayRequestSchema.parse({ demoFault })).toEqual({ demoFault });
});

test.each([{}, { demoFault: 'unknown' }])('rechaza una solicitud de pago con %j', (request) => {
  expect(InternalPayRequestSchema.safeParse(request).success).toBe(false);
});

test('usa un UUID como clave de idempotencia del pago', () => {
  expect(IDEMPOTENCY_KEY_HEADER).toBe('idempotency-key');
  expect(IdempotencyKeySchema.parse(eventId)).toBe(eventId);
  expect(IdempotencyKeySchema.safeParse('clave-no-válida').success).toBe(false);
});

test.each([
  ['idempotency_key_required', 400],
  ['reservation_expired', 409],
  ['payment_already_started', 409],
] as const)('publica el estado HTTP de %s', (code, status) => {
  expect(ERROR_CODES[code]).toEqual({ status, message: expect.any(String) });
});

test.each([{ totalClp: 18000.5 }, { secondsLeft: -1 }])(
  'rechaza una reserva con %j',
  (fields) => {
    expect(
      ReservationSchema.safeParse({ ...reservation, ...fields }).success,
    ).toBe(false);
  },
);

test('conserva los datos opcionales de un error de F2', () => {
  const response = {
    error: {
      code: 'active_hold_exists',
      message: 'Ya tienes una retención activa en este evento.',
      seats: ['F7'],
      reservationId: reservation.id,
      status: reservation.status,
      retryAfterSeconds: 60,
    },
  };
  expect(ApiErrorSchema.parse(response)).toEqual(response);
});
