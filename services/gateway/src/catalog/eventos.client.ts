import { Inject, Injectable } from '@nestjs/common';
import {
  CatalogEventListSchema,
  CORRELATION_HEADER,
  type CatalogEventList,
} from '@ticketera/contracts';
import { ZodError } from 'zod';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

type CatalogFailureReason = 'timeout' | `http_${number}` | 'contract' | 'network';

export class CatalogUnavailableError extends Error {
  constructor(readonly reason: CatalogFailureReason, cause?: unknown) {
    super('El catálogo no está disponible.', { cause });
    this.name = 'CatalogUnavailableError';
  }
}

@Injectable()
export class EventosClient {
  constructor(@Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig) {}

  async listEvents(correlationId: string): Promise<CatalogEventList> {
    const signal = AbortSignal.timeout(this.config.EVENTOS_TIMEOUT_MS);
    try {
      const response = await fetch(
        new URL('/events', this.config.EVENTOS_URL),
        {
          headers: { [CORRELATION_HEADER]: correlationId },
          redirect: 'error',
          signal,
        },
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new CatalogUnavailableError(`http_${response.status}`);
      }
      return CatalogEventListSchema.parse(JSON.parse(await response.text()));
    } catch (error) {
      if (error instanceof CatalogUnavailableError) throw error;

      let reason: CatalogFailureReason = 'network';
      if (signal.aborted) {
        reason = 'timeout';
      } else if (error instanceof SyntaxError || error instanceof ZodError) {
        reason = 'contract';
      }
      throw new CatalogUnavailableError(reason, error);
    }
  }
}
