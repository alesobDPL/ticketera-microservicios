import { Controller, Get, Headers, Param } from '@nestjs/common';
import { INTERNAL_USER_EMAIL_HEADER, type EmailPreviewResponse } from '@ticketera/contracts';
import { apiError, requireOwnerEmail, requireUuid } from './tickets.controller';
import { TicketsRepository } from './tickets.repository';

@Controller('reservations')
export class EmailPreviewController {
  constructor(private readonly tickets: TicketsRepository) {}

  @Get(':id/email')
  async getEmail(
    @Headers(INTERNAL_USER_EMAIL_HEADER) emailHeader: string | undefined,
    @Param('id') reservationId: string,
  ): Promise<EmailPreviewResponse> {
    const ownerEmail = requireOwnerEmail(emailHeader);
    const reservationUuid = requireUuid(reservationId);
    // Decisión 9: el texto siempre es el que ya quedó guardado, nunca se regenera.
    const row = await this.tickets.findNotificationForOwner(reservationUuid, ownerEmail);
    if (!row) throw apiError('reservation_not_found');
    return {
      email: {
        reservationId: row.reservation_id,
        to: row.recipient,
        subject: row.subject,
        text: row.body_text,
        status: row.status,
        sentAt: row.sent_at ? row.sent_at.toISOString() : null,
      },
    };
  }
}
