import { Inject, Injectable } from '@nestjs/common';
import {
  CatalogEventListSchema,
  CORRELATION_HEADER,
  type CatalogEventList,
} from '@ticketera/contracts';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

export class CatalogUnavailableError extends Error {
  constructor(cause?: unknown) {
    super('El catálogo no está disponible.', { cause });
    this.name = 'CatalogUnavailableError';
  }
}

@Injectable()
export class EventosClient {
  constructor(@Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig) {}

  async listEvents(correlationId: string): Promise<CatalogEventList> {
    try {
      const response = await fetch(
        new URL('/events', this.config.EVENTOS_URL),
        {
          headers: { [CORRELATION_HEADER]: correlationId },
          redirect: 'error',
          signal: AbortSignal.timeout(this.config.EVENTOS_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Eventos respondió con HTTP ${response.status}.`);
      }
      return CatalogEventListSchema.parse(await response.json());
    } catch (error) {
      throw new CatalogUnavailableError(error);
    }
  }
}
