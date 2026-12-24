import {
  ApiErrorSchema,
  EmailPreviewResponseSchema,
  TicketListResponseSchema,
  TicketVerifyResponseSchema,
  type EmailPreview,
  type Ticket,
  type TicketVerifyRequest,
  type TicketVerifyResponse,
} from '@ticketera/contracts';

async function request(path: string, init?: RequestInit, allowMissing = false) {
  const response = await fetch(`/api${path}`, { credentials: 'same-origin', cache: 'no-store', ...init });
  if (response.ok || (allowMissing && response.status === 404)) return response;

  const body: unknown = await response.json().catch(() => null);
  const parsed = ApiErrorSchema.safeParse(body);
  const { error } = parsed.success ? parsed.data : ApiErrorSchema.parse({
    error: { code: 'request_failed', message: 'No pudimos completar la solicitud. Prueba de nuevo.' },
  });
  if (response.status === 429 && error.retryAfterSeconds === undefined) {
    const header = response.headers.get('Retry-After');
    if (header && /^\d+$/.test(header)) error.retryAfterSeconds = Number(header);
  }
  throw { status: response.status, error };
}

export async function fetchTickets(reservationId?: string): Promise<Ticket[]> {
  const query = reservationId ? `?reservationId=${encodeURIComponent(reservationId)}` : '';
  const response = await request(`/tickets${query}`);
  return TicketListResponseSchema.parse(await response.json()).tickets;
}

export async function verifyTicket(id: string, qrPayload: string): Promise<TicketVerifyResponse> {
  const body: TicketVerifyRequest = { qrPayload };
  const response = await request(`/tickets/${encodeURIComponent(id)}/verify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return TicketVerifyResponseSchema.parse(await response.json());
}

export async function fetchEmailPreview(reservationId: string): Promise<EmailPreview | null> {
  const response = await request(`/reservations/${encodeURIComponent(reservationId)}/email`, undefined, true);
  if (response.status === 404) return null;
  return EmailPreviewResponseSchema.parse(await response.json()).email;
}
