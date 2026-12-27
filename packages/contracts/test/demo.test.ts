import {
  DEMO_FAULT_TTL_SECONDS,
  DemoFaultRequestSchema,
  DemoFaultResponseSchema,
  DemoFaultStateSchema,
  DemoServiceStatusSchema,
  DemoStateSchema,
  DemoStreamEventSchema,
  DemoTraceSchema,
} from '../src';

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

const demoTrace = { ...trace, id: 'c427a836-9eac-4db4-9814-bf1b75dea715' };

const serviceStatus = {
  service: 'pagos',
  instanceId: 'pagos-1',
  health: 'up',
  breaker: 'closed',
  queueDepth: 0,
};

const demoState = {
  services: [serviceStatus],
  rabbitmq: { health: 'up', queueDepth: 3 },
};

test('DEMO_FAULT_TTL_SECONDS vale 120', () => {
  expect(DEMO_FAULT_TTL_SECONDS).toBe(120);
});

test('acepta una solicitud de falla válida', () => {
  expect(DemoFaultRequestSchema.parse({ mode: 'fail' })).toEqual({ mode: 'fail' });
});

test('rechaza una solicitud de falla con un modo desconocido', () => {
  expect(DemoFaultRequestSchema.safeParse({ mode: 'boom' }).success).toBe(false);
});

test('rechaza una solicitud de falla sin modo', () => {
  expect(DemoFaultRequestSchema.safeParse({}).success).toBe(false);
});

test('acepta un estado de falla activa', () => {
  const state = { mode: 'slow', secondsLeft: 42 };
  expect(DemoFaultStateSchema.parse(state)).toEqual(state);
});

test('acepta un estado sin falla con 0 segundos restantes', () => {
  const state = { mode: 'none', secondsLeft: 0 };
  expect(DemoFaultStateSchema.parse(state)).toEqual(state);
});

test('rechaza un estado sin falla con segundos restantes distintos de 0', () => {
  expect(DemoFaultStateSchema.safeParse({ mode: 'none', secondsLeft: 5 }).success).toBe(false);
});

test('rechaza un estado de falla con segundos restantes negativos', () => {
  expect(DemoFaultStateSchema.safeParse({ mode: 'fail', secondsLeft: -1 }).success).toBe(false);
});

test('acepta una respuesta de falla', () => {
  const response = { fault: { mode: 'fail', secondsLeft: 10 } };
  expect(DemoFaultResponseSchema.parse(response)).toEqual(response);
});

test('acepta el estado de un servicio', () => {
  expect(DemoServiceStatusSchema.parse(serviceStatus)).toEqual(serviceStatus);
});

test('acepta el estado de un servicio sin instancia, circuito ni cola', () => {
  const status = {
    service: 'eventos',
    instanceId: null,
    health: 'unknown',
    breaker: null,
    queueDepth: null,
  };
  expect(DemoServiceStatusSchema.parse(status)).toEqual(status);
});

test('rechaza un estado de servicio con cola negativa', () => {
  expect(
    DemoServiceStatusSchema.safeParse({ ...serviceStatus, queueDepth: -1 }).success,
  ).toBe(false);
});

test('rechaza un estado de servicio con salud desconocida', () => {
  expect(
    DemoServiceStatusSchema.safeParse({ ...serviceStatus, health: 'boom' }).success,
  ).toBe(false);
});

test('acepta el estado agregado de la consola', () => {
  expect(DemoStateSchema.parse(demoState)).toEqual(demoState);
});

test('rechaza el estado agregado con una cola de RabbitMQ negativa', () => {
  expect(
    DemoStateSchema.safeParse({
      ...demoState,
      rabbitmq: { health: 'up', queueDepth: -1 },
    }).success,
  ).toBe(false);
});

test('acepta una traza de demo con id', () => {
  expect(DemoTraceSchema.parse(demoTrace)).toEqual(demoTrace);
});

test('rechaza una traza de demo sin id', () => {
  expect(DemoTraceSchema.safeParse(trace).success).toBe(false);
});

test('rechaza una traza de demo con un id que no es uuid', () => {
  expect(
    DemoTraceSchema.safeParse({ ...demoTrace, id: 'no-es-un-uuid' }).success,
  ).toBe(false);
});

test.each([
  { type: 'state', state: demoState },
  { type: 'trace', trace: demoTrace },
  { type: 'fault', fault: { mode: 'fail', secondsLeft: 10 } },
])('acepta un evento de stream de tipo $type', (event) => {
  expect(DemoStreamEventSchema.parse(event)).toEqual(event);
});

test('rechaza un evento de stream con un tipo desconocido', () => {
  expect(
    DemoStreamEventSchema.safeParse({ type: 'boom', state: demoState }).success,
  ).toBe(false);
});

test('rechaza un evento de stream de falla con un modo desconocido', () => {
  expect(
    DemoStreamEventSchema.safeParse({
      type: 'fault',
      fault: { mode: 'boom', secondsLeft: 10 },
    }).success,
  ).toBe(false);
});

test('rechaza un evento de stream de estado con cola negativa', () => {
  expect(
    DemoStreamEventSchema.safeParse({
      type: 'state',
      state: { ...demoState, rabbitmq: { health: 'up', queueDepth: -1 } },
    }).success,
  ).toBe(false);
});
