import {
  GatewayChargeResponseSchema,
  type PaymentRejectionReason,
} from '@ticketera/contracts';

export type GatewayResult =
  { statusCode: number; body: unknown } | { error: unknown };

export type DefinitiveResult =
  | { status: 'approved'; providerChargeId: string }
  | { status: 'rejected'; reason: PaymentRejectionReason };

export type GatewayClassification =
  DefinitiveResult | { status: 'uncertain'; lastError: string };

function errorCode(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('code' in error) return error.code;
  if (
    'cause' in error &&
    typeof error.cause === 'object' &&
    error.cause !== null &&
    'code' in error.cause
  ) {
    return error.cause.code;
  }
  return undefined;
}

export function classifyGatewayResponse(
  result: GatewayResult,
): GatewayClassification {
  if ('statusCode' in result) {
    if (result.statusCode >= 400 && result.statusCode < 600) {
      return { status: 'rejected', reason: 'gateway_error' };
    }
    const body = GatewayChargeResponseSchema.safeParse(result.body);
    if (result.statusCode >= 200 && result.statusCode < 300 && body.success) {
      return {
        status: 'approved',
        providerChargeId: body.data.providerChargeId,
      };
    }
    return { status: 'uncertain', lastError: 'invalid_response' };
  }

  const { error } = result;
  const code = errorCode(error);
  if (code === 'ECONNREFUSED')
    return { status: 'rejected', reason: 'gateway_error' };
  if (
    (typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error.name === 'AbortError' || error.name === 'TimeoutError')) ||
    code === 'ETIMEDOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return { status: 'uncertain', lastError: 'timeout' };
  }
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') {
    return { status: 'uncertain', lastError: code };
  }
  return { status: 'uncertain', lastError: 'gateway_connection_error' };
}
