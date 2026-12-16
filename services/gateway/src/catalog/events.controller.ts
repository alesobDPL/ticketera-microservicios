import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import type { ApiError, EventListResponse } from '@ticketera/contracts';
import { CorrelationId } from '@ticketera/observability';
import { PinoLogger } from 'nestjs-pino';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { CatalogUnavailableError, EventosClient } from './eventos.client';

@Controller('events')
export class EventsController {
  constructor(
    private readonly eventos: EventosClient,
    private readonly logger: PinoLogger,
  ) {}

  @Get()
  @RateLimit('read')
  async listEvents(
    @CorrelationId() correlationId: string,
  ): Promise<EventListResponse> {
    try {
      const { events } = await this.eventos.listEvents(correlationId);
      return {
        events: events.map((event) => ({ ...event, availability: null })),
      };
    } catch (error) {
      if (!(error instanceof CatalogUnavailableError)) throw error;

      this.logger.warn({ reason: error.reason }, error.message);
      const response: ApiError = {
        error: { code: 'catalog_unavailable', message: error.message },
      };
      throw new ServiceUnavailableException(response);
    }
  }
}
