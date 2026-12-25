import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ERROR_CODES,
  INTERNAL_USER_EMAIL_HEADER,
  TicketVerifyRequestSchema,
  type Ticket,
  type TicketListResponse,
  type TicketResponse,
  type TicketVerifyResponse,
} from '@ticketera/contracts';
import { z } from 'zod';
import { ENTRADAS_CONFIG, type EntradasConfig } from '../config';
import { qrDataUrl } from './qr-image';
import { signTicket, verifyTicketPayload } from './ticket-code';
import { TicketsRepository, type TicketRow } from './tickets.repository';

const ownerEmailSchema = z.email();
export const ticketIdSchema = z.uuid();

/** Construye el cuerpo de error `{ error: { code, message } }` de `ApiErrorSchema`. */
export function apiError(code: keyof typeof ERROR_CODES): HttpException {
  const entry = ERROR_CODES[code];
  return new HttpException({ error: { code, message: entry.message } }, entry.status);
}

/** Valida `x-user-email`; 400 `invalid_request` si falta o no es un correo válido. */
export function requireOwnerEmail(headerValue: string | undefined): string {
  const result = ownerEmailSchema.safeParse(headerValue);
  if (!result.success) {
    throw apiError('invalid_request');
  }
  return result.data;
}

/** Valida que `id` tenga forma de UUID; 400 `invalid_request` si no. */
export function requireUuid(id: string): string {
  const result = ticketIdSchema.safeParse(id);
  if (!result.success) {
    throw apiError('invalid_request');
  }
  return result.data;
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

@Controller('tickets')
export class TicketsController {
  constructor(
    private readonly tickets: TicketsRepository,
    @Inject(ENTRADAS_CONFIG) private readonly config: EntradasConfig,
  ) {}

  @Get()
  async list(
    @Headers(INTERNAL_USER_EMAIL_HEADER) emailHeader: string | undefined,
    @Query('reservationId') reservationId?: string,
  ): Promise<TicketListResponse> {
    const ownerEmail = requireOwnerEmail(emailHeader);
    const rows = await this.tickets.listByOwner(ownerEmail, reservationId);
    const tickets = await Promise.all(rows.map((row) => this.toTicket(row)));
    return { tickets };
  }

  @Get(':id')
  async getOne(
    @Headers(INTERNAL_USER_EMAIL_HEADER) emailHeader: string | undefined,
    @Param('id') id: string,
  ): Promise<TicketResponse> {
    const ownerEmail = requireOwnerEmail(emailHeader);
    const ticketId = requireUuid(id);
    const row = await this.tickets.findByIdAndOwner(ticketId, ownerEmail);
    if (!row) throw apiError('ticket_not_found');
    return { ticket: await this.toTicket(row) };
  }

  @Post(':id/verify')
  @HttpCode(200)
  async verify(
    @Headers(INTERNAL_USER_EMAIL_HEADER) emailHeader: string | undefined,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<TicketVerifyResponse> {
    const ownerEmail = requireOwnerEmail(emailHeader);
    const ticketId = requireUuid(id);
    const parsedBody = TicketVerifyRequestSchema.safeParse(body);
    if (!parsedBody.success) throw apiError('invalid_request');

    // Orden exacto (encargo): dueño-o-404 → firma/id inválidos → demo_expired → UPDATE atómico.
    const row = await this.tickets.findByIdAndOwner(ticketId, ownerEmail);
    if (!row) throw apiError('ticket_not_found');

    const verified = verifyTicketPayload(this.config.TICKET_HMAC_SECRET, parsedBody.data.qrPayload);
    if (!verified || verified.ticketId !== row.id) {
      return { result: 'invalid', usedAt: toIso(row.used_at) };
    }

    if (row.demo_expired) {
      return { result: 'demo_expired', usedAt: toIso(row.used_at) };
    }

    const updated = await this.tickets.markUsed(row.id, ownerEmail);
    if (updated) {
      return { result: 'valid', usedAt: toIso(updated.used_at) };
    }

    // Perdió la carrera (decisión 8): otro UPDATE ganó primero. Se informa el usedAt guardado.
    const current = await this.tickets.findByIdAndOwner(row.id, ownerEmail);
    const usedAt = toIso(current?.used_at ?? row.used_at);
    // El UPDATE tampoco toca una entrada que venció entre la lectura y la escritura (N6).
    if (current?.demo_expired) {
      return { result: 'demo_expired', usedAt };
    }
    return { result: 'already_used', usedAt };
  }

  private async toTicket(row: TicketRow): Promise<Ticket> {
    const expired = row.demo_expired;
    let qrPayload: string | null = null;
    let qrImage: string | null = null;
    if (!expired) {
      qrPayload = signTicket(this.config.TICKET_HMAC_SECRET, row.id).qrPayload;
      qrImage = await qrDataUrl(qrPayload);
    }
    return {
      id: row.id,
      reservationId: row.reservation_id,
      event: {
        id: row.event_id,
        name: row.event_name,
        startsAt: row.event_starts_at.toISOString(),
      },
      seat: { seatId: row.seat_id, label: row.seat_label },
      code: row.code,
      qrPayload,
      qrImage,
      issuedAt: row.issued_at.toISOString(),
      usedAt: toIso(row.used_at),
      demoExpired: expired,
    };
  }
}
