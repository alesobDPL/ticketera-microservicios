import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CreateHoldRequestSchema,
  ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  InternalCreateHoldRequestSchema,
  InternalPayRequestSchema,
  ReservationSchema,
  type ReservationResponse,
} from '@ticketera/contracts';
import { CorrelationId } from '@ticketera/observability';
import { PinoLogger } from 'nestjs-pino';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequireSessionGuard } from '../auth/require-session.guard';
import type { SessionUser } from '../auth/session.service';
import { UsersRepository } from '../auth/users.repository';
import {
  CatalogUnavailableError,
  EventosClient,
} from '../catalog/eventos.client';
import { DemoFaultReader } from '../demo/demo-fault.reader';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import {
  ReservasClient,
  ReservasResponseError,
  ReservasUnavailableError,
} from './reservas.client';

function reservationError(code: keyof typeof ERROR_CODES): HttpException {
  const { status, message } = ERROR_CODES[code];
  return new HttpException({ error: { code, message } }, status);
}

@Controller('reservations')
@UseGuards(RequireSessionGuard)
export class ReservationsController {
  constructor(
    private readonly eventos: EventosClient,
    private readonly reservas: ReservasClient,
    private readonly users: UsersRepository,
    private readonly demoFault: DemoFaultReader,
    private readonly logger: PinoLogger,
  ) {}

  @Post()
  @RateLimit('write')
  async createHold(
    @Body() body: unknown,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<ReservationResponse> {
    const request = CreateHoldRequestSchema.safeParse(body);
    if (!request.success) throw reservationError('invalid_request');

    const { eventId, seatIds } = request.data;
    const detail = await this.proxy(
      this.eventos.getEventDetail(eventId, correlationId, session.id),
    );
    if (!detail) throw reservationError('event_not_found');
    const catalogSeats = new Set(detail.seats.map(({ seatId }) => seatId));
    if (seatIds.some((seatId) => !catalogSeats.has(seatId)))
      throw reservationError('invalid_seats');

    const buyer = await this.users.findById(session.id);
    if (!buyer || buyer.type !== session.type)
      throw reservationError('unauthorized');

    const internalRequest = InternalCreateHoldRequestSchema.parse({
      ...request.data,
      eventId: detail.event.id,
      buyer,
      event: detail.event,
    });
    return this.proxy(
      this.reservas.createHold(internalRequest, {
        correlationId,
        userId: session.id,
      }),
    );
  }

  @Post(':id/pay')
  @HttpCode(202)
  @RateLimit('write')
  async pay(
    @Param('id') id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: unknown,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<ReservationResponse> {
    if (!ReservationSchema.shape.id.safeParse(id).success)
      throw reservationError('invalid_request');
    const idempotencyKey = IdempotencyKeySchema.safeParse(key);
    if (!idempotencyKey.success)
      throw reservationError('idempotency_key_required');

    const demoFault = await this.demoFault.read(session.id);
    const body = InternalPayRequestSchema.parse({ demoFault });
    return this.proxy(
      this.reservas.pay(id, idempotencyKey.data, body, {
        correlationId,
        userId: session.id,
      }),
    );
  }

  @Get('active')
  @RateLimit('read')
  getActiveHold(
    @Query('eventId') eventId: unknown,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<ReservationResponse> {
    const event = CreateHoldRequestSchema.shape.eventId.safeParse(eventId);
    if (!event.success) throw reservationError('invalid_request');
    return this.proxy(
      this.reservas.getActiveHold(event.data, {
        correlationId,
        userId: session.id,
      }),
    );
  }

  @Get(':id')
  @RateLimit('read')
  getReservation(
    @Param('id') id: string,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<ReservationResponse> {
    if (!ReservationSchema.shape.id.safeParse(id).success)
      throw reservationError('invalid_request');
    return this.proxy(
      this.reservas.getReservation(id, { correlationId, userId: session.id }),
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @RateLimit('write')
  releaseHold(
    @Param('id') id: string,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<void> {
    if (!ReservationSchema.shape.id.safeParse(id).success)
      throw reservationError('invalid_request');
    return this.proxy(
      this.reservas.releaseHold(id, { correlationId, userId: session.id }),
    );
  }

  private async proxy<T>(result: Promise<T>): Promise<T> {
    try {
      return await result;
    } catch (error) {
      if (error instanceof ReservasResponseError)
        throw new HttpException(error.response, error.status);
      if (error instanceof ReservasUnavailableError) {
        this.logger.warn({ reason: error.reason }, error.message);
        throw reservationError('reservations_unavailable');
      }
      if (error instanceof CatalogUnavailableError) {
        this.logger.warn({ reason: error.reason }, error.message);
        throw new HttpException(
          {
            error: { code: 'catalog_unavailable', message: error.message },
          },
          503,
        );
      }
      throw error;
    }
  }
}
