import { HeartbeatSchema, TraceSchema } from '../src';

const trace = {
  kind: 'trace',
  correlationId: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11',
  userId: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a12',
  service: 'pagos',
  step: 'pagos',
  status: 'retry',
  detail: 'Reintento de cobro',
  occurredAt: '2028-01-22T23:00:00Z',
};
const heartbeat = {
  kind: 'heartbeat',
  service: 'eventos',
  instanceId: 'eventos-1',
  health: 'up',
  breaker: null,
  queueDepth: null,
  occurredAt: trace.occurredAt,
};

test('acepta una traza de reintento de pagos', () => {
  expect(TraceSchema.parse(trace)).toEqual(trace);
});

test('acepta una traza con reservationId', () => {
  const withReservation = {
    ...trace,
    reservationId: 'c427a836-9eac-4db4-9814-bf1b75dea715',
  };
  expect(TraceSchema.parse(withReservation)).toEqual(withReservation);
});

test('rechaza una traza con reservationId que no es uuid', () => {
  expect(
    TraceSchema.safeParse({ ...trace, reservationId: 'no-es-un-uuid' }).success,
  ).toBe(false);
});

test('rechaza detalles de más de 500 caracteres', () => {
  expect(
    TraceSchema.safeParse({ ...trace, detail: 'a'.repeat(501) }).success,
  ).toBe(false);
});

test('acepta un heartbeat sin circuito ni cola', () => {
  expect(HeartbeatSchema.parse(heartbeat)).toEqual(heartbeat);
});

test('rechaza la profundidad de cola negativa', () => {
  expect(
    HeartbeatSchema.safeParse({ ...heartbeat, queueDepth: -1 }).success,
  ).toBe(false);
});
