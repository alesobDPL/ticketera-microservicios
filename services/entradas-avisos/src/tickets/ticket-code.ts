import { createHmac, timingSafeEqual } from 'node:crypto';
import { TICKET_QR_PREFIX, TicketCodeSchema, TicketQrPayloadSchema } from '@ticketera/contracts';

export function signTicket(secret: string, ticketId: string): { signature: string; qrPayload: string } {
  const message = `${TICKET_QR_PREFIX}.${ticketId}`;
  const signature = createHmac('sha256', secret).update(message).digest('base64url');
  const qrPayload = TicketQrPayloadSchema.parse(`${message}.${signature}`);

  return { signature, qrPayload };
}

export function verifyTicketPayload(secret: string, qrPayload: string): { ticketId: string } | null {
  if (!TicketQrPayloadSchema.safeParse(qrPayload).success) {
    return null;
  }

  const [, ticketId, signature] = qrPayload.split('.');
  const expected = Buffer.from(signTicket(secret, ticketId).signature, 'ascii');
  const actual = Buffer.from(signature, 'ascii');

  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  return { ticketId };
}

export function readableCode(ticketId: string): string {
  return TicketCodeSchema.parse(`TK-${ticketId.slice(0, 8).toUpperCase()}`);
}
