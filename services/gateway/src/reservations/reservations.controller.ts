import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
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
import { EventosClient } from '../catalog/eventos.client';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';
import { DemoFaultReader } from '../demo/demo-fault.reader';
import { clientKey } from '../rate-limit/client-key';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { ReservasClient } from './reservas.client';
import { proxyReservas, reservationError } from './reservas-proxy';

@Controller('reservations')
@UseGuards(RequireSessionGuard)
export class ReservationsController {
  constructor(
    private readonly eventos: EventosClient,
    private readonly reservas: ReservasClient,
    private readonly users: UsersRepository,
    private readonly demoFault: DemoFaultReader,
    private readonly logger: PinoLogger,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  @Post()
  @RateLimit('write')
  async createHold(
    @Body() body: unknown,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
    @Req() incoming: IncomingMessage,
  ): Promise<ReservationResponse> {
    const request = CreateHoldRequestSchema.safeParse(body);
    if (!request.success) throw reservationError('invalid_request');

    const { eventId, seatIds } = request.data;
    const detail = await proxyReservas(
      this.eventos.getEventDetail(eventId, correlationId, session.id),
      this.logger,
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
      // La calcula `gateway`: la que mande el visitante ya se descartó.
      clientKey: clientKey(incoming, this.config),
    });
    return proxyReservas(
      this.reservas.createHold(internalRequest, {
        correlationId,
        userId: session.id,
      }),
      this.logger,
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
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<ReservationResponse> {
    if (!ReservationSchema.shape.id.safeParse(id).success)
      throw reservationError('invalid_request');
    const idempotencyKey = IdempotencyKeySchema.safeParse(key);
    if (!idempotencyKey.success)
      throw reservationError('idempotency_key_required');

    const demoFault = await this.demoFault.read(session.id);
    if (demoFault !== 'none')
      await this.limitFaultCharge(session.id, id, response);
    const body = InternalPayRequestSchema.parse({ demoFault });
    return proxyReservas(
      this.reservas.pay(id, idempotencyKey.data, body, {
        correlationId,
        userId: session.id,
      }),
      this.logger,
    );
  }

  // Un cobro con falla ocupa a `pagos` varios segundos: se limita por comprador.
  private async limitFaultCharge(
    userId: string,
    reservationId: string,
    response: ServerResponse,
  ): Promise<void> {
    const retryAfterSeconds = await this.demoFault.claimCharge(
      userId,
      reservationId,
    );
    if (retryAfterSeconds === undefined) return;

    response.setHeader('Retry-After', retryAfterSeconds);
    const { status, message } = ERROR_CODES.rate_limited;
    throw new HttpException(
      {
        error: {
          code: 'rate_limited',
          message: message.replace('N', String(retryAfterSeconds)),
          retryAfterSeconds,
        },
      },
      status,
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
    return proxyReservas(
      this.reservas.getActiveHold(event.data, {
        correlationId,
        userId: session.id,
      }),
      this.logger,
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
    return proxyReservas(
      this.reservas.getReservation(id, { correlationId, userId: session.id }),
      this.logger,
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
    return proxyReservas(
      this.reservas.releaseHold(id, { correlationId, userId: session.id }),
      this.logger,
    );
  }
}
