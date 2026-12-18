import { classifyGatewayResponse } from '../src/charges/classify';

describe('Clasificación de la respuesta de la pasarela', () => {
  const body = { providerChargeId: 'cargo-1', status: 'approved' };

  it.each([200, 201])('aprueba HTTP %i con cuerpo válido', (statusCode) => {
    expect(classifyGatewayResponse({ statusCode, body })).toEqual({
      status: 'approved',
      providerChargeId: body.providerChargeId,
    });
  });

  it.each([undefined, 'ilegible', {}, { ...body, status: 'rejected' }])(
    'considera incierto HTTP 201 con cuerpo inválido %j',
    (invalid) => {
      expect(
        classifyGatewayResponse({ statusCode: 201, body: invalid }),
      ).toEqual({
        status: 'uncertain',
        lastError: 'invalid_response',
      });
    },
  );

  it.each([400, 503])('rechaza definitivamente HTTP %i', (statusCode) => {
    expect(classifyGatewayResponse({ statusCode, body })).toEqual({
      status: 'rejected',
      reason: 'gateway_error',
    });
  });

  it('rechaza una conexión rehusada antes del envío', () => {
    const error = new TypeError('fetch failed', {
      cause: { code: 'ECONNREFUSED' },
    });
    expect(classifyGatewayResponse({ error })).toEqual({
      status: 'rejected',
      reason: 'gateway_error',
    });
  });

  it.each(['AbortError', 'TimeoutError'])('considera incierto %s', (name) => {
    expect(
      classifyGatewayResponse({ error: new DOMException('timeout', name) }),
    ).toEqual({
      status: 'uncertain',
      lastError: 'timeout',
    });
  });

  it.each(['ECONNRESET', 'UND_ERR_SOCKET'])(
    'considera incierto un corte %s',
    (code) => {
      const error = new TypeError('fetch failed', { cause: { code } });
      expect(classifyGatewayResponse({ error })).toEqual({
        status: 'uncertain',
        lastError: code,
      });
    },
  );
});
