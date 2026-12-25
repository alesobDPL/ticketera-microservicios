import type { DemoTrace } from '@ticketera/contracts';
import { buildSaga, currentPaymentStep } from './saga';

const userId = '3a27e6a4-9b36-4a9d-9d9a-6f6a2e6f6a2e';
const correlationId = 'd630ce34-91a4-431b-9868-f627f1984e14';
const reservationId = 'b1f1b1f1-91a4-431b-9868-f627f1984e14';

function trace(overrides: Partial<DemoTrace>): DemoTrace {
  return {
    id: 'aaaaaaaa-91a4-431b-9868-f627f1984e14',
    kind: 'trace',
    correlationId,
    userId,
    service: 'reservas',
    step: 'reservas',
    status: 'started',
    detail: 'Asientos retenidos',
    occurredAt: '2027-01-01T00:00:00Z',
    ...overrides,
  };
}

it('sin trazas, devuelve los 4 pasos en estado idle y sin correlationId', () => {
  expect(buildSaga([])).toEqual({
    correlationId: null,
    steps: [
      { step: 'reservas', status: 'idle', detail: null },
      { step: 'pagos', status: 'idle', detail: null },
      { step: 'entradas', status: 'idle', detail: null },
      { step: 'avisos', status: 'idle', detail: null },
    ],
  });
});

it('toma el correlationId solo de la traza más reciente', () => {
  const traces = [
    trace({ correlationId: 'old-correlation', occurredAt: '2027-01-01T00:00:00Z' }),
    trace({ correlationId, occurredAt: '2027-01-01T00:00:05Z' }),
  ];

  expect(buildSaga(traces).correlationId).toBe(correlationId);
});

it('calcula el estado de cada paso desde su traza más reciente', () => {
  const traces = [
    trace({ step: 'reservas', status: 'started', detail: 'Asientos retenidos', occurredAt: '2027-01-01T00:00:00Z' }),
    trace({ step: 'reservas', status: 'ok', detail: 'Saga iniciada', occurredAt: '2027-01-01T00:00:05Z' }),
    trace({ step: 'pagos', status: 'retry', detail: 'Intento 1 de 4', occurredAt: '2027-01-01T00:00:06Z' }),
    trace({ step: 'pagos', status: 'ok', detail: 'Intento 2 de 4: aprobado', occurredAt: '2027-01-01T00:00:03Z' }),
  ];

  const { steps } = buildSaga(traces);
  expect(steps.find((step) => step.step === 'reservas')).toEqual({
    step: 'reservas', status: 'ok', detail: 'Saga iniciada',
  });
  expect(steps.find((step) => step.step === 'pagos')).toEqual({
    step: 'pagos', status: 'retry', detail: 'Intento 1 de 4',
  });
  expect(steps.find((step) => step.step === 'entradas')).toEqual({ step: 'entradas', status: 'idle', detail: null });
  expect(steps.find((step) => step.step === 'avisos')).toEqual({ step: 'avisos', status: 'idle', detail: null });
});

it('currentPaymentStep devuelve el detail de la traza más reciente de pagos para esa reserva', () => {
  const traces = [
    trace({ step: 'pagos', reservationId, detail: 'Intento 1 de 4', occurredAt: '2027-01-01T00:00:00Z' }),
    trace({ step: 'pagos', reservationId, detail: 'Intento 2 de 4: aprobado', occurredAt: '2027-01-01T00:00:05Z' }),
    trace({ step: 'pagos', reservationId: 'otra-reserva', detail: 'no debe contar', occurredAt: '2027-01-01T00:00:10Z' }),
  ];

  expect(currentPaymentStep(traces, reservationId)).toBe('Intento 2 de 4: aprobado');
});

it('currentPaymentStep devuelve null si no hay ninguna traza de pagos para esa reserva', () => {
  const traces = [trace({ step: 'reservas', reservationId })];

  expect(currentPaymentStep(traces, reservationId)).toBeNull();
});

it('calcula los cuatro pasos solo con las trazas de la compra más reciente', () => {
  const first = (['reservas', 'pagos', 'entradas', 'avisos'] as const).map((step, index) => trace({
    correlationId: 'primera-compra', step, status: 'ok', detail: `ok ${step}`, occurredAt: `2027-01-01T00:00:0${index}Z`,
  }));
  const second = trace({
    step: 'reservas', status: 'started', detail: 'Asientos retenidos', occurredAt: '2027-01-01T00:01:00Z',
  });

  expect(buildSaga([...first, second])).toEqual({
    correlationId,
    steps: [
      { step: 'reservas', status: 'started', detail: 'Asientos retenidos' },
      { step: 'pagos', status: 'idle', detail: null },
      { step: 'entradas', status: 'idle', detail: null },
      { step: 'avisos', status: 'idle', detail: null },
    ],
  });
});
