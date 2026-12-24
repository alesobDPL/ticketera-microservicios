import {
  CORRELATION_HEADER,
  DEMO_FAULT_HEADER,
  GatewayChargeRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  type DemoFault,
} from '@ticketera/contracts';
import type { PagosConfig } from '../config';
import {
  classifyGatewayResponse,
  type GatewayClassification,
  type GatewayResult,
} from './classify';

export class PasarelaClient {
  constructor(private readonly config: PagosConfig) {}

  async charge(
    chargeId: string,
    amount: number,
    demoFault: DemoFault,
    correlationId: string,
  ): Promise<GatewayClassification> {
    try {
      const response = await fetch(
        new URL('/charges', this.config.PASARELA_URL),
        {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'content-type': 'application/json',
            [IDEMPOTENCY_KEY_HEADER]: chargeId,
            [DEMO_FAULT_HEADER]: demoFault,
            [CORRELATION_HEADER]: correlationId,
          },
          body: JSON.stringify(
            GatewayChargeRequestSchema.parse({ amountClp: amount }),
          ),
          signal: AbortSignal.timeout(this.config.PASARELA_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        return classifyGatewayResponse({
          statusCode: response.status,
          body: undefined,
        });
      }
      const body: unknown = await response.json().catch((error: unknown) => {
        if (
          typeof error === 'object' &&
          error !== null &&
          'name' in error &&
          error.name === 'SyntaxError'
        ) {
          return undefined;
        }
        throw error;
      });
      return classifyGatewayResponse({ statusCode: response.status, body });
    } catch (error) {
      return classifyGatewayResponse({ error });
    }
  }

  async void(chargeId: string, correlationId: string): Promise<GatewayResult> {
    try {
      const response = await fetch(
        new URL(`/charges/${chargeId}/void`, this.config.PASARELA_URL),
        {
          method: 'POST',
          redirect: 'manual',
          headers: {
            [CORRELATION_HEADER]: correlationId,
          },
          signal: AbortSignal.timeout(this.config.PASARELA_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        return { statusCode: response.status, body: undefined };
      }
      const body: unknown = await response.json().catch((error: unknown) => {
        if (
          typeof error === 'object' &&
          error !== null &&
          'name' in error &&
          error.name === 'SyntaxError'
        ) {
          return undefined;
        }
        throw error;
      });
      return { statusCode: response.status, body };
    } catch (error) {
      return { error };
    }
  }

  async refund(
    chargeId: string,
    correlationId: string,
  ): Promise<GatewayResult> {
    try {
      const response = await fetch(
        new URL(`/charges/${chargeId}/refund`, this.config.PASARELA_URL),
        {
          method: 'POST',
          redirect: 'manual',
          headers: {
            [CORRELATION_HEADER]: correlationId,
          },
          signal: AbortSignal.timeout(this.config.PASARELA_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        return { statusCode: response.status, body: undefined };
      }
      const body: unknown = await response.json().catch((error: unknown) => {
        if (
          typeof error === 'object' &&
          error !== null &&
          'name' in error &&
          error.name === 'SyntaxError'
        ) {
          return undefined;
        }
        throw error;
      });
      return { statusCode: response.status, body };
    } catch (error) {
      return { error };
    }
  }
}
