import { Inject, Injectable } from '@nestjs/common';
import {
  ApiErrorSchema,
  AvailabilityCountsSchema,
  CORRELATION_HEADER,
  ERROR_CODES,
  INTERNAL_USER_HEADER,
  ReservationResponseSchema,
  SeatStatesSchema,
  type ApiError,
  type InternalCreateHoldRequest,
} from '@ticketera/contracts';
import { z, ZodError, type ZodType } from 'zod';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

type ReservasFailureReason =
  'timeout' | `http_${number}` | 'contract' | 'network';

export class ReservasUnavailableError extends Error {
  constructor(
    readonly reason: ReservasFailureReason,
    cause?: unknown,
  ) {
    super(ERROR_CODES.reservations_unavailable.message, { cause });
    this.name = 'ReservasUnavailableError';
  }
}

export class ReservasResponseError extends Error {
  constructor(
    readonly status: number,
    readonly response: ApiError,
  ) {
    super(response.error.message);
    this.name = 'ReservasResponseError';
  }
}

export interface ReservasRequestContext {
  correlationId: string;
  userId?: string;
}

interface ReservasRequestOptions {
  method?: 'POST' | 'DELETE';
  body?: InternalCreateHoldRequest;
  successStatus?: number;
  errorStatuses?: readonly number[];
}

@Injectable()
export class ReservasClient {
  constructor(@Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig) {}

  getAvailability(context: ReservasRequestContext) {
    return this.request('/availability', AvailabilityCountsSchema, context);
  }

  getSeatStates(eventId: string, context: ReservasRequestContext) {
    return this.request(
      `/events/${encodeURIComponent(eventId)}/seat-states`,
      SeatStatesSchema.refine((states) => states.eventId === eventId),
      context,
    );
  }

  createHold(body: InternalCreateHoldRequest, context: ReservasRequestContext) {
    return this.request('/reservations', ReservationResponseSchema, context, {
      method: 'POST',
      body,
      successStatus: 201,
      errorStatuses: [400, 409],
    });
  }

  getActiveHold(eventId: string, context: ReservasRequestContext) {
    return this.request(
      `/reservations/active?${new URLSearchParams({ eventId })}`,
      ReservationResponseSchema,
      context,
      { errorStatuses: [400, 404] },
    );
  }

  getReservation(id: string, context: ReservasRequestContext) {
    return this.request(
      `/reservations/${encodeURIComponent(id)}`,
      ReservationResponseSchema,
      context,
      { errorStatuses: [400, 404] },
    );
  }

  releaseHold(id: string, context: ReservasRequestContext): Promise<void> {
    return this.request(
      `/reservations/${encodeURIComponent(id)}`,
      z.void(),
      context,
      { method: 'DELETE', successStatus: 204, errorStatuses: [400, 404, 409] },
    );
  }

  private async request<T>(
    path: string,
    schema: ZodType<T>,
    { correlationId, userId }: ReservasRequestContext,
    {
      method,
      body,
      successStatus = 200,
      errorStatuses = [],
    }: ReservasRequestOptions = {},
  ): Promise<T> {
    const signal = AbortSignal.timeout(this.config.RESERVAS_TIMEOUT_MS);
    const headers = new Headers({ [CORRELATION_HEADER]: correlationId });
    if (userId) headers.set(INTERNAL_USER_HEADER, userId);
    if (body) headers.set('Content-Type', 'application/json');
    try {
      const response = await fetch(new URL(path, this.config.RESERVAS_URL), {
        headers,
        method,
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal,
      });
      if (errorStatuses.includes(response.status)) {
        const error = ApiErrorSchema.parse(JSON.parse(await response.text()));
        throw new ReservasResponseError(response.status, error);
      }
      if (response.status !== successStatus) {
        await response.body?.cancel().catch(() => undefined);
        throw new ReservasUnavailableError(`http_${response.status}`);
      }
      const data: unknown =
        response.status === 204 ? undefined : JSON.parse(await response.text());
      return schema.parse(data);
    } catch (error) {
      if (
        error instanceof ReservasResponseError ||
        error instanceof ReservasUnavailableError
      )
        throw error;

      let reason: ReservasFailureReason = 'network';
      if (signal.aborted) {
        reason = 'timeout';
      } else if (error instanceof SyntaxError || error instanceof ZodError) {
        reason = 'contract';
      }
      throw new ReservasUnavailableError(reason, error);
    }
  }
}
