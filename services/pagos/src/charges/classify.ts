import {
  GatewayChargeResponseSchema,
  type PaymentRejectionReason,
} from '@ticketera/contracts';
import type { z } from 'zod';

export type GatewayResult =
  { statusCode: number; body: unknown } | { error: unknown };

export type DefinitiveResult =
  | { status: 'approved'; providerChargeId: string }
  | { status: 'rejected'; reason: PaymentRejectionReason; voided?: boolean };

export type ChargeClassification =
  | { kind: 'approved'; providerChargeId: string }
  | { kind: 'declined'; lastError: string }
  | { kind: 'failed'; lastError: string }
  | { kind: 'uncertain'; lastError: string };

// Nombre que sigue usando PasarelaClient hasta la Tarea 6.
export type GatewayClassification = ChargeClassification;

type AuxClassification<T> =
  | { kind: 'ok'; body: T }
  | { kind: 'not_found' }
  | { kind: 'voided' }
  | { kind: 'failed'; lastError: string };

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

function classifyGatewayError(
  error: unknown,
): Extract<ChargeClassification, { kind: 'failed' | 'uncertain' }> {
  const code = errorCode(error);
  if (code === 'ECONNREFUSED' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return { kind: 'failed', lastError: code };
  }
  if (
    (typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error.name === 'AbortError' || error.name === 'TimeoutError')) ||
    code === 'ETIMEDOUT'
  ) {
    return { kind: 'uncertain', lastError: 'timeout' };
  }
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') {
    return { kind: 'uncertain', lastError: code };
  }
  return { kind: 'uncertain', lastError: 'gateway_connection_error' };
}

export function classifyGatewayResponse(
  result: GatewayResult,
): ChargeClassification {
  if ('error' in result) return classifyGatewayError(result.error);

  const { statusCode } = result;
  if (statusCode >= 400 && statusCode < 500) {
    return { kind: 'declined', lastError: `http_${statusCode}` };
  }
  if (statusCode >= 500 && statusCode < 600) {
    return { kind: 'failed', lastError: `http_${statusCode}` };
  }
  const body = GatewayChargeResponseSchema.safeParse(result.body);
  if (statusCode >= 200 && statusCode < 300 && body.success) {
    return {
      kind: 'approved',
      providerChargeId: body.data.providerChargeId,
    };
  }
  return { kind: 'uncertain', lastError: 'invalid_response' };
}

export function classifyAuxResponse<Schema extends z.ZodType>(
  result: GatewayResult,
  schema: Schema,
): AuxClassification<z.output<Schema>> {
  if ('error' in result) {
    return {
      kind: 'failed',
      lastError: classifyGatewayError(result.error).lastError,
    };
  }

  const { statusCode } = result;
  if (statusCode === 404) return { kind: 'not_found' };
  if (statusCode === 409) return { kind: 'voided' };
  if (statusCode < 200 || statusCode >= 300) {
    return { kind: 'failed', lastError: `http_${statusCode}` };
  }
  const body = schema.safeParse(result.body);
  if (body.success) return { kind: 'ok', body: body.data };
  return { kind: 'failed', lastError: 'invalid_response' };
}
