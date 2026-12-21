import {
  DEMO_FAULT_HEADER,
  GatewayChargeRequestSchema,
  GatewayChargeResponseSchema,
  GatewayRefundResponseSchema,
  GatewayVoidResponseSchema,
} from '../src';

test('exporta la cabecera del modo de falla de la pasarela', () => {
  expect(DEMO_FAULT_HEADER).toBe('x-demo-fault');
});

test('acepta una solicitud de cobro válida', () => {
  const request = { amountClp: 18000 };
  expect(GatewayChargeRequestSchema.parse(request)).toEqual(request);
});

test.each([{}, { amountClp: -1 }, { amountClp: 18000.5 }])(
  'rechaza una solicitud de cobro con %j',
  (request) => {
    expect(GatewayChargeRequestSchema.safeParse(request).success).toBe(false);
  },
);

test('acepta una respuesta de cobro aprobado', () => {
  const response = { providerChargeId: 'provider-123', status: 'approved' };
  expect(GatewayChargeResponseSchema.parse(response)).toEqual(response);
});

test.each([
  { status: 'approved' },
  { providerChargeId: 'provider-123', status: 'rejected' },
])('rechaza una respuesta de cobro con %j', (response) => {
  expect(GatewayChargeResponseSchema.safeParse(response).success).toBe(false);
});

const providerRefundId = 'c427a836-9eac-4db4-9814-bf1b75dea715';

test('acepta una respuesta de anulación', () => {
  const response = { status: 'voided' };
  expect(GatewayVoidResponseSchema.parse(response)).toEqual(response);
});

test('rechaza una respuesta de anulación con otro estado', () => {
  expect(GatewayVoidResponseSchema.safeParse({ status: 'approved' }).success).toBe(false);
});

test('acepta una respuesta de reembolso', () => {
  const response = { providerRefundId, status: 'refunded' };
  expect(GatewayRefundResponseSchema.parse(response)).toEqual(response);
});

test.each([
  { providerRefundId, status: 'voided' },
  { providerRefundId: 'invalid', status: 'refunded' },
  { status: 'refunded' },
])('rechaza una respuesta de reembolso con %j', (response) => {
  expect(GatewayRefundResponseSchema.safeParse(response).success).toBe(false);
});
