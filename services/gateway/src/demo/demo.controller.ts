import type { ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  Res,
  Sse,
  UseGuards,
  type MessageEvent,
} from '@nestjs/common';
import {
  DemoFaultRequestSchema,
  ReservationSchema,
  type DemoFaultResponse,
  type DemoFaultState,
  type ReservationResponse,
} from '@ticketera/contracts';
import { CorrelationId } from '@ticketera/observability';
import { PinoLogger } from 'nestjs-pino';
import { catchError, throwError, type Observable } from 'rxjs';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequireSessionGuard } from '../auth/require-session.guard';
import type { SessionUser } from '../auth/session.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { ReservasClient } from '../reservations/reservas.client';
import {
  proxyReservas,
  reservationError,
} from '../reservations/reservas-proxy';
import { DemoFaultReader } from './demo-fault.reader';
import { DemoHubClosedError, DemoStreamLimitError } from './demo-hub';
import { DemoTracesRuntime } from './demo-traces.runtime';

@Controller('demo')
@UseGuards(RequireSessionGuard)
export class DemoController {
  constructor(
    private readonly reservas: ReservasClient,
    private readonly demoFault: DemoFaultReader,
    private readonly traces: DemoTracesRuntime,
    private readonly logger: PinoLogger,
  ) {}

  @Post('faults')
  @HttpCode(200)
  @RateLimit('demo')
  async setFault(
    @Body() body: unknown,
    @CurrentUser() session: SessionUser,
  ): Promise<DemoFaultResponse> {
    const request = DemoFaultRequestSchema.safeParse(body);
    if (!request.success) throw reservationError('invalid_request');

    let fault: DemoFaultState;
    try {
      fault = await this.demoFault.write(session.id, request.data.mode);
    } catch {
      this.logger.warn('Redis no responde al guardar el modo de falla');
      throw reservationError('demo_unavailable');
    }
    this.traces.notifyFault(session.id, fault);
    return { fault };
  }

  @Post('reservations/:id/expire')
  @HttpCode(200)
  @RateLimit('demo')
  expire(
    @Param('id') id: string,
    @CurrentUser() session: SessionUser,
    @CorrelationId() correlationId: string,
  ): Promise<ReservationResponse> {
    if (!ReservationSchema.shape.id.safeParse(id).success)
      throw reservationError('invalid_request');
    return proxyReservas(
      this.reservas.expire(id, { correlationId, userId: session.id }),
      this.logger,
    );
  }

  @Sse('stream')
  @RateLimit('read')
  stream(
    @CurrentUser() session: SessionUser,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Observable<MessageEvent> {
    return this.traces.stream(session.id, response).pipe(
      catchError((error: unknown) =>
        throwError(() => {
          if (error instanceof DemoStreamLimitError)
            return reservationError('demo_stream_limit');
          if (error instanceof DemoHubClosedError)
            return reservationError('demo_unavailable');
          return error;
        }),
      ),
    );
  }
}
