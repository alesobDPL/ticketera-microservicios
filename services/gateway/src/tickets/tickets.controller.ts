import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ERROR_CODES,
  ReservationSchema,
  TicketSchema,
  TicketVerifyRequestSchema,
  type EmailPreviewResponse,
  type TicketListResponse,
  type TicketResponse,
  type TicketVerifyResponse,
} from '@ticketera/contracts';
import { CorrelationId } from '@ticketera/observability';
import { PinoLogger } from 'nestjs-pino';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequireSessionGuard } from '../auth/require-session.guard';
import type { SessionUser } from '../auth/session.service';
import { UsersRepository } from '../auth/users.repository';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import {
  EntradasClient,
  EntradasResponseError,
  EntradasUnavailableError,
  type EntradasRequestContext,
} from './entradas.client';

function ticketError(code: keyof typeof ERROR_CODES): HttpException {
  const { status, message } = ERROR_CODES[code];
  return new HttpException({ error: { code, message } }, status);
}

@Controller()
@UseGuards(RequireSessionGuard)
export class TicketsController {
  constructor(
    private readonly entradas: EntradasClient,
    private readonly users: UsersRepository,
    private readonly logger: PinoLogger,
  ) {}

  @Get('tickets')
  @RateLimit('read')
  async listTickets(
    @Query('reservationId') reservationId: unknown,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<TicketListResponse> {
    const reservation = ReservationSchema.shape.id
      .optional()
      .safeParse(reservationId);
    if (!reservation.success) throw ticketError('invalid_request');
    const context = await this.context(session, correlationId);
    return this.proxy(this.entradas.listTickets(context, reservation.data));
  }

  @Get('tickets/:id')
  @RateLimit('read')
  async getTicket(
    @Param('id') id: string,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<TicketResponse> {
    if (!TicketSchema.shape.id.safeParse(id).success)
      throw ticketError('invalid_request');
    const context = await this.context(session, correlationId);
    return this.proxy(this.entradas.getTicket(context, id));
  }

  @Post('tickets/:id/verify')
  @HttpCode(200)
  @RateLimit('write')
  async verifyTicket(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<TicketVerifyResponse> {
    if (!TicketSchema.shape.id.safeParse(id).success)
      throw ticketError('invalid_request');
    const request = TicketVerifyRequestSchema.safeParse(body);
    if (!request.success) throw ticketError('invalid_request');
    const context = await this.context(session, correlationId);
    return this.proxy(this.entradas.verifyTicket(context, id, request.data));
  }

  @Get('reservations/:id/email')
  @RateLimit('read')
  async getEmailPreview(
    @Param('id') id: string,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<EmailPreviewResponse> {
    if (!ReservationSchema.shape.id.safeParse(id).success)
      throw ticketError('invalid_request');
    const context = await this.context(session, correlationId);
    return this.proxy(this.entradas.getEmailPreview(context, id));
  }

  private async context(
    session: SessionUser,
    correlationId: string,
  ): Promise<EntradasRequestContext> {
    const buyer = await this.users.findById(session.id);
    if (!buyer || buyer.type !== session.type)
      throw ticketError('unauthorized');
    return { correlationId, userId: session.id, userEmail: buyer.email };
  }

  private async proxy<T>(result: Promise<T>): Promise<T> {
    try {
      return await result;
    } catch (error) {
      if (error instanceof EntradasResponseError)
        throw new HttpException(error.response, error.status);
      if (error instanceof EntradasUnavailableError) {
        this.logger.warn({ reason: error.reason }, error.message);
        throw ticketError('tickets_unavailable');
      }
      throw error;
    }
  }
}
