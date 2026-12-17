import {
  DEMO_FAULT_HEADER,
  GatewayChargeRequestSchema,
  GatewayChargeResponseSchema,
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
