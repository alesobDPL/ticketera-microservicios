import {
  ApiErrorSchema,
  CreateHoldRequestSchema,
  InternalCreateHoldRequestSchema,
  ReservationSchema,
  ReservationStatusSchema,
} from '../src';

const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const sixSeats = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
const reservation = {
  id: 'c427a836-9eac-4db4-9814-bf1b75dea715',
  eventId,
  status: 'HELD',
  seats: [{ seatId: 'F1', label: 'F1' }],
  totalClp: 18000,
  expiresAt: '2028-01-22T23:10:00.000Z',
  secondsLeft: 600,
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
