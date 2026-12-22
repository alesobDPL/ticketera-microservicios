import { Inject, Injectable } from '@nestjs/common';
import {
  CORRELATION_HEADER,
  EmailPreviewResponseSchema,
  ERROR_CODES,
  INTERNAL_USER_EMAIL_HEADER,
  INTERNAL_USER_HEADER,
  TicketListResponseSchema,
  TicketResponseSchema,
  TicketVerifyResponseSchema,
  type ApiError,
  type TicketVerifyRequest,
} from '@ticketera/contracts';
import { ZodError, type ZodType } from 'zod';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

type EntradasFailureReason =
  'timeout' | `http_${number}` | 'contract' | 'network';

export class EntradasUnavailableError extends Error {
  constructor(
    readonly reason: EntradasFailureReason,
    cause?: unknown,
  ) {
    super(ERROR_CODES.tickets_unavailable.message, { cause });
    this.name = 'EntradasUnavailableError';
  }
}

export class EntradasResponseError extends Error {
  constructor(
    readonly status: number,
    readonly response: ApiError,
  ) {
    super(response.error.message);
    this.name = 'EntradasResponseError';
  }
}

export interface EntradasRequestContext {
  correlationId: string;
  userId: string;
  userEmail: string;
}

interface EntradasRequestOptions {
  method?: 'POST';
  body?: TicketVerifyRequest;
  notFoundCode?: 'ticket_not_found' | 'reservation_not_found';
}

@Injectable()
export class EntradasClient {
  constructor(@Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig) {}

  listTickets(context: EntradasRequestContext, reservationId?: string) {
    const path =
      reservationId === undefined
        ? '/tickets'
        : `/tickets?${new URLSearchParams({ reservationId })}`;
    return this.request(path, TicketListResponseSchema, context);
  }

  getTicket(context: EntradasRequestContext, id: string) {
    return this.request(
      `/tickets/${encodeURIComponent(id)}`,
      TicketResponseSchema,
      context,
    );
  }

  verifyTicket(
    context: EntradasRequestContext,
    id: string,
    body: TicketVerifyRequest,
  ) {
    return this.request(
      `/tickets/${encodeURIComponent(id)}/verify`,
      TicketVerifyResponseSchema,
      context,
      { method: 'POST', body },
    );
  }

  getEmailPreview(context: EntradasRequestContext, reservationId: string) {
    return this.request(
      `/reservations/${encodeURIComponent(reservationId)}/email`,
      EmailPreviewResponseSchema,
      context,
      { notFoundCode: 'reservation_not_found' },
    );
  }

  private async request<T>(
    path: string,
    schema: ZodType<T>,
    { correlationId, userId, userEmail }: EntradasRequestContext,
    {
      method,
      body,
      notFoundCode = 'ticket_not_found',
    }: EntradasRequestOptions = {},
  ): Promise<T> {
    const signal = AbortSignal.timeout(this.config.ENTRADAS_AVISOS_TIMEOUT_MS);
    const headers = new Headers({
      [CORRELATION_HEADER]: correlationId,
      [INTERNAL_USER_HEADER]: userId,
      [INTERNAL_USER_EMAIL_HEADER]: userEmail,
    });
    if (body) headers.set('Content-Type', 'application/json');
    try {
      const response = await fetch(
        new URL(path, this.config.ENTRADAS_AVISOS_URL),
        {
          headers,
          method,
          body: body ? JSON.stringify(body) : undefined,
          redirect: 'error',
          signal,
        },
      );
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        throw new EntradasResponseError(404, {
          error: {
            code: notFoundCode,
            message: ERROR_CODES[notFoundCode].message,
          },
        });
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        throw new EntradasUnavailableError(`http_${response.status}`);
      }
      const data: unknown = JSON.parse(await response.text());
      return schema.parse(data);
    } catch (error) {
      if (
        error instanceof EntradasResponseError ||
        error instanceof EntradasUnavailableError
      )
        throw error;

      let reason: EntradasFailureReason = 'network';
      if (signal.aborted) {
        reason = 'timeout';
      } else if (error instanceof SyntaxError || error instanceof ZodError) {
        reason = 'contract';
      }
      throw new EntradasUnavailableError(reason, error);
    }
  }
}
