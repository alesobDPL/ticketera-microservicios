import { Inject, Injectable } from '@nestjs/common';
import {
  CatalogEventDetailSchema,
  CatalogEventListSchema,
  CORRELATION_HEADER,
  INTERNAL_USER_HEADER,
  type CatalogEventDetail,
  type CatalogEventList,
} from '@ticketera/contracts';
import { ZodError, type ZodType } from 'zod';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

type CatalogFailureReason =
  'timeout' | `http_${number}` | 'contract' | 'network';

export class CatalogUnavailableError extends Error {
  constructor(
    readonly reason: CatalogFailureReason,
    cause?: unknown,
  ) {
    super('El catálogo no está disponible.', { cause });
    this.name = 'CatalogUnavailableError';
  }
}

@Injectable()
export class EventosClient {
  constructor(@Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig) {}

  listEvents(
    correlationId: string,
    userId?: string,
  ): Promise<CatalogEventList> {
    return this.get('/events', CatalogEventListSchema, correlationId, userId);
  }

  getEventDetail(
    eventId: string,
    correlationId: string,
    userId?: string,
  ): Promise<CatalogEventDetail | null> {
    return this.get<CatalogEventDetail | null>(
      `/events/${encodeURIComponent(eventId)}`,
      CatalogEventDetailSchema.refine(
        ({ event }) => event.id.toLowerCase() === eventId.toLowerCase(),
      ),
      correlationId,
      userId,
      () => null,
    );
  }

  private async get<T>(
    path: string,
    schema: ZodType<T>,
    correlationId: string,
    userId?: string,
    onNotFound?: () => T,
  ): Promise<T> {
    const signal = AbortSignal.timeout(this.config.EVENTOS_TIMEOUT_MS);
    const headers = new Headers({ [CORRELATION_HEADER]: correlationId });
    if (userId) headers.set(INTERNAL_USER_HEADER, userId);
    try {
      const response = await fetch(new URL(path, this.config.EVENTOS_URL), {
        headers,
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status === 404 && onNotFound) return onNotFound();
        throw new CatalogUnavailableError(`http_${response.status}`);
      }
      return schema.parse(JSON.parse(await response.text()));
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
