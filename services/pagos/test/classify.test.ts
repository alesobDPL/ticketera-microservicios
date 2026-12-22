import {
  GatewayRefundResponseSchema,
  GatewayVoidResponseSchema,
} from '@ticketera/contracts';
import {
  classifyAuxResponse,
  classifyGatewayResponse,
} from '../src/charges/classify';

describe('Clasificación de la respuesta de la pasarela', () => {
  const body = { providerChargeId: 'cargo-1', status: 'approved' };

  it.each([200, 201])('aprueba HTTP %i con cuerpo válido', (statusCode) => {
    expect(classifyGatewayResponse({ statusCode, body })).toEqual({
      kind: 'approved',
      providerChargeId: body.providerChargeId,
    });
  });

  it.each([undefined, 'ilegible', {}, { ...body, status: 'rejected' }])(
    'considera incierto HTTP 201 con cuerpo inválido %j',
    (invalid) => {
      expect(
        classifyGatewayResponse({ statusCode: 201, body: invalid }),
      ).toEqual({
        kind: 'uncertain',
        lastError: 'invalid_response',
      });
    },
  );

  it.each([400, 404, 409])(
    'clasifica HTTP %i como rechazo de negocio',
    (statusCode) => {
      expect(classifyGatewayResponse({ statusCode, body })).toEqual({
        kind: 'declined',
        lastError: `http_${statusCode}`,
      });
    },
  );

  it.each([500, 503])(
    'clasifica HTTP %i como falla reintentable',
    (statusCode) => {
      expect(classifyGatewayResponse({ statusCode, body })).toEqual({
        kind: 'failed',
        lastError: `http_${statusCode}`,
      });
    },
  );

  it.each(['ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'])(
    'clasifica %s como falla antes del envío (H8)',
    (code) => {
      expect(classifyGatewayResponse({ error: { code } })).toEqual({
        kind: 'failed',
        lastError: code,
      });
      const error = new TypeError('fetch failed', { cause: { code } });
      expect(classifyGatewayResponse({ error })).toEqual({
        kind: 'failed',
        lastError: code,
      });
    },
  );

  it.each(['AbortError', 'TimeoutError'])('considera incierto %s', (name) => {
    expect(
      classifyGatewayResponse({ error: new DOMException('timeout', name) }),
    ).toEqual({
      kind: 'uncertain',
      lastError: 'timeout',
    });
  });

  it.each(['ECONNRESET', 'UND_ERR_SOCKET'])(
    'considera incierto un corte %s',
    (code) => {
      const error = new TypeError('fetch failed', { cause: { code } });
      expect(classifyGatewayResponse({ error })).toEqual({
        kind: 'uncertain',
        lastError: code,
      });
    },
  );

  it('considera incierto ETIMEDOUT', () => {
    expect(classifyGatewayResponse({ error: { code: 'ETIMEDOUT' } })).toEqual({
      kind: 'uncertain',
      lastError: 'timeout',
    });
  });

  it('considera incierto cualquier otro error de red', () => {
    expect(
      classifyGatewayResponse({ error: new Error('fetch failed') }),
    ).toEqual({
      kind: 'uncertain',
      lastError: 'gateway_connection_error',
    });
  });

  it('considera incierta una redirección', () => {
    expect(classifyGatewayResponse({ statusCode: 302, body })).toEqual({
      kind: 'uncertain',
      lastError: 'invalid_response',
    });
  });
});

describe('Clasificación de respuestas de anulación y reembolso', () => {
  const voidBody = { status: 'voided' };
  const refundBody = {
    status: 'refunded',
    providerRefundId: 'd290f1ee-6c54-4b01-90e6-d701748f0851',
  };

  it('acepta una anulación válida', () => {
    expect(
      classifyAuxResponse(
        { statusCode: 200, body: voidBody },
        GatewayVoidResponseSchema,
      ),
    ).toEqual({ kind: 'ok', body: voidBody });
  });

  it('acepta un reembolso válido', () => {
    expect(
      classifyAuxResponse(
        { statusCode: 201, body: refundBody },
        GatewayRefundResponseSchema,
      ),
    ).toEqual({ kind: 'ok', body: refundBody });
  });

  it.each([
    { schema: GatewayVoidResponseSchema, body: refundBody },
    { schema: GatewayRefundResponseSchema, body: voidBody },
    {
      schema: GatewayRefundResponseSchema,
      body: { ...refundBody, providerRefundId: 'inválido' },
    },
  ])(
    'falla si el cuerpo 2xx no valida contra su esquema',
    ({ schema, body }) => {
      expect(classifyAuxResponse({ statusCode: 200, body }, schema)).toEqual({
        kind: 'failed',
        lastError: 'invalid_response',
      });
    },
  );

  it.each([GatewayVoidResponseSchema, GatewayRefundResponseSchema])(
    'distingue 404 y 409 según su estado HTTP',
    (schema) => {
      expect(
        classifyAuxResponse({ statusCode: 404, body: undefined }, schema),
      ).toEqual({ kind: 'not_found' });
      expect(
        classifyAuxResponse({ statusCode: 409, body: undefined }, schema),
      ).toEqual({ kind: 'voided' });
    },
  );

  it.each([302, 400, 401, 500, 503])('falla con HTTP %i', (statusCode) => {
    expect(
      classifyAuxResponse(
        { statusCode, body: voidBody },
        GatewayVoidResponseSchema,
      ),
    ).toEqual({
      kind: 'failed',
      lastError: `http_${statusCode}`,
    });
  });

  it.each(['AbortError', 'TimeoutError'])('falla con %s', (name) => {
    expect(
      classifyAuxResponse(
        { error: new DOMException('timeout', name) },
        GatewayRefundResponseSchema,
      ),
    ).toEqual({
      kind: 'failed',
      lastError: 'timeout',
    });
  });

  it.each([
    'ECONNREFUSED',
    'UND_ERR_CONNECT_TIMEOUT',
    'ECONNRESET',
    'UND_ERR_SOCKET',
  ])('falla con un error de conexión %s', (code) => {
    const error = new TypeError('fetch failed', { cause: { code } });
    expect(classifyAuxResponse({ error }, GatewayVoidResponseSchema)).toEqual({
      kind: 'failed',
      lastError: code,
    });
  });

  it('falla con ETIMEDOUT', () => {
    expect(
      classifyAuxResponse(
        { error: { code: 'ETIMEDOUT' } },
        GatewayVoidResponseSchema,
      ),
    ).toEqual({
      kind: 'failed',
      lastError: 'timeout',
    });
  });

  it('falla con cualquier otro error de red', () => {
    expect(
      classifyAuxResponse(
        { error: new Error('fetch failed') },
        GatewayRefundResponseSchema,
      ),
    ).toEqual({
      kind: 'failed',
      lastError: 'gateway_connection_error',
    });
  });
});
