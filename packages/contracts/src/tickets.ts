import { z } from 'zod';
import { EventSeedSchema } from './catalog';
import { ReservationSchema } from './reservations';

export const TICKET_QR_PREFIX = 'TKT1';

export const TicketQrPayloadSchema = z.string().regex(
  /^TKT1\.[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.[A-Za-z0-9_-]{43}$/,
);
export const TicketCodeSchema = z.string().regex(/^TK-[0-9A-F]{8}$/);
export const TicketVerifyResultSchema = z.enum([
  'valid',
  'already_used',
  'demo_expired',
  'invalid',
]);

export const TicketSchema = z.object({
  id: z.uuid(),
  reservationId: z.uuid(),
  event: EventSeedSchema.pick({ id: true, name: true, startsAt: true }),
  seat: ReservationSchema.shape.seats.element,
  code: TicketCodeSchema,
  // Ambos campos deben ser null si y solo si demoExpired es true.
  qrPayload: TicketQrPayloadSchema.nullable(),
  qrImage: z.string().startsWith('data:image/png;base64,').nullable(),
  issuedAt: z.iso.datetime({ offset: true }),
  usedAt: z.iso.datetime({ offset: true }).nullable(),
  demoExpired: z.boolean(),
});

export const TicketListResponseSchema = z.object({ tickets: z.array(TicketSchema) });
export const TicketResponseSchema = z.object({ ticket: TicketSchema });

export const TicketVerifyRequestSchema = z.object({ qrPayload: z.string().max(200) });
export const TicketVerifyResponseSchema = z.object({
  result: TicketVerifyResultSchema,
  usedAt: z.iso.datetime({ offset: true }).nullable(),
});

export const NotificationStatusSchema = z.enum(['PENDING', 'SENT', 'FAILED']);
export const EmailPreviewSchema = z.object({
  reservationId: z.uuid(),
  to: z.email(),
  subject: z.string(),
  text: z.string(),
  status: NotificationStatusSchema,
  sentAt: z.iso.datetime({ offset: true }).nullable(),
});
export const EmailPreviewResponseSchema = z.object({ email: EmailPreviewSchema });

export type TicketQrPayload = z.infer<typeof TicketQrPayloadSchema>;
export type TicketCode = z.infer<typeof TicketCodeSchema>;
export type TicketVerifyResult = z.infer<typeof TicketVerifyResultSchema>;
export type Ticket = z.infer<typeof TicketSchema>;
export type TicketListResponse = z.infer<typeof TicketListResponseSchema>;
export type TicketResponse = z.infer<typeof TicketResponseSchema>;
export type TicketVerifyRequest = z.infer<typeof TicketVerifyRequestSchema>;
export type TicketVerifyResponse = z.infer<typeof TicketVerifyResponseSchema>;
export type NotificationStatus = z.infer<typeof NotificationStatusSchema>;
export type EmailPreview = z.infer<typeof EmailPreviewSchema>;
export type EmailPreviewResponse = z.infer<typeof EmailPreviewResponseSchema>;
