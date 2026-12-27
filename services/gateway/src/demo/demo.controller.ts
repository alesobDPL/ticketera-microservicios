import type { ServerResponse } from 'node:http';
import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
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
import type { SessionRequest } from '../auth/session.middleware';
import type { SessionUser } from '../auth/session.service';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';
import { clientIp } from '../rate-limit/client-ip';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { ReservasClient } from '../reservations/reservas.client';
import {
  proxyReservas,
  reservationError,
} from '../reservations/reservas-proxy';
import { DemoFaultReader } from './demo-fault.reader';
import {
  DemoHubCapacityError,
  DemoHubClosedError,
  DemoStreamLimitError,
} from './demo-hub';
import { DemoTracesRuntime } from './demo-traces.runtime';

@Controller('demo')
@UseGuards(RequireSessionGuard)
export class DemoController {
  constructor(
    private readonly reservas: ReservasClient,
    private readonly demoFault: DemoFaultReader,
    private readonly traces: DemoTracesRuntime,
    private readonly logger: PinoLogger,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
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
    @Req() request: SessionRequest,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Observable<MessageEvent> {
    const ip = clientIp(request, this.config.TRUST_PROXY);
    return this.traces.stream({ userId: session.id, ip }, response).pipe(
      catchError((error: unknown) =>
        throwError(() => {
          if (error instanceof DemoStreamLimitError)
            return reservationError('demo_stream_limit');
          if (
            error instanceof DemoHubCapacityError ||
            error instanceof DemoHubClosedError
          )
            return reservationError('demo_unavailable');
          return error;
        }),
      ),
    );
  }
}
