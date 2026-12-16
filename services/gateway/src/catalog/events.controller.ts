import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  CatalogEventSchema,
  ERROR_CODES,
  EventDetailResponseSchema,
  FEW_LEFT_RATIO,
  SeatMapResponseSchema,
  type ApiError,
  type Availability,
  type CatalogEventDetail,
  type EventDetailResponse,
  type EventListResponse,
  type SeatMapResponse,
  type SeatStates,
} from '@ticketera/contracts';
import { CorrelationId } from '@ticketera/observability';
import { PinoLogger } from 'nestjs-pino';
import { CurrentUser } from '../auth/current-user.decorator';
import type { SessionUser } from '../auth/session.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import {
  ReservasClient,
  ReservasUnavailableError,
  type ReservasRequestContext,
} from '../reservations/reservas.client';
import { CatalogUnavailableError, EventosClient } from './eventos.client';

export function toAvailability(counts?: {
  total: number;
  available: number;
}): Availability | null {
  if (!counts) return null;
  if (counts.available === 0) return 'sold_out';
  return counts.available / counts.total < FEW_LEFT_RATIO
    ? 'few_left'
    : 'available';
}

export function buildSeatMap(
  detail: CatalogEventDetail,
  states: SeatStates,
  log: Pick<PinoLogger, 'warn'>,
): SeatMapResponse {
  const statuses = new Map(
    states.seats.map(({ seatId, status }) => [seatId, status]),
  );
  return SeatMapResponseSchema.parse({
    eventId: detail.event.id,
    layout: detail.layout,
    seats: detail.seats.map((seat) => {
      const status = statuses.get(seat.seatId);
      if (!status) {
        log.warn(
          { eventId: detail.event.id, seatId: seat.seatId },
          'Falta el estado del asiento en reservas.',
        );
      }
      return { ...seat, status: status ?? 'sold' };
    }),
  });
}

@Controller('events')
export class EventsController {
  constructor(
    private readonly eventos: EventosClient,
    private readonly reservas: ReservasClient,
    private readonly logger: PinoLogger,
  ) {}

  @Get()
  @RateLimit('read')
  async listEvents(
    @CorrelationId() correlationId: string,
    @CurrentUser() user?: SessionUser,
  ): Promise<EventListResponse> {
    const { events } = await this.readCatalog(
      this.eventos.listEvents(correlationId, user?.id),
    );
    const availability = events.length
      ? await this.readAvailability({ correlationId, userId: user?.id })
      : new Map<string, Availability | null>();
    return {
      events: events.map((event) => ({
        ...event,
        availability: availability.get(event.id) ?? null,
      })),
    };
  }

  @Get(':id')
  @RateLimit('read')
  async getEventDetail(
    @Param('id') eventId: string,
    @CorrelationId() correlationId: string,
    @CurrentUser() user?: SessionUser,
  ): Promise<EventDetailResponse> {
    const context = { correlationId, userId: user?.id };
    const { event } = await this.readDetail(eventId, context);
    const availability = await this.readAvailability(context);
    return EventDetailResponseSchema.parse({
      event: { ...event, availability: availability.get(event.id) ?? null },
    });
  }

  @Get(':id/seats')
  @RateLimit('read')
  async getSeatMap(
    @Param('id') eventId: string,
    @CorrelationId() correlationId: string,
    @CurrentUser() user?: SessionUser,
  ): Promise<SeatMapResponse> {
    const context = { correlationId, userId: user?.id };
    const detail = await this.readDetail(eventId, context);
    try {
      const states = await this.reservas.getSeatStates(detail.event.id, context);
      return buildSeatMap(detail, states, this.logger);
    } catch (error) {
      if (!(error instanceof ReservasUnavailableError)) throw error;

      this.logger.warn({ reason: error.reason }, error.message);
      throw new ServiceUnavailableException({
        error: { code: 'reservations_unavailable', message: error.message },
      });
    }
  }

  private async readAvailability(context: ReservasRequestContext) {
    try {
      const { events } = await this.reservas.getAvailability(context);
      return new Map(
        events.map((counts) => [counts.eventId, toAvailability(counts)]),
      );
    } catch (error) {
      if (!(error instanceof ReservasUnavailableError)) throw error;

      this.logger.warn({ reason: error.reason }, error.message);
      return new Map<string, Availability | null>();
    }
  }

  private async readDetail(
    eventId: string,
    { correlationId, userId }: ReservasRequestContext,
  ) {
    const detail = CatalogEventSchema.shape.id.safeParse(eventId).success
      ? await this.readCatalog(
          this.eventos.getEventDetail(eventId, correlationId, userId),
        )
      : null;
    if (!detail) {
      throw new NotFoundException({
        error: {
          code: 'event_not_found',
          message: ERROR_CODES.event_not_found.message,
        },
      });
    }
    return detail;
  }

  private async readCatalog<T>(result: Promise<T>): Promise<T> {
    try {
      return await result;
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
