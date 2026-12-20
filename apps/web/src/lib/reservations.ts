import {
  ApiErrorSchema,
  EventDetailResponseSchema,
  IDEMPOTENCY_KEY_HEADER,
  ReservationResponseSchema,
  SeatMapResponseSchema,
  type CreateHoldRequest,
  type Reservation,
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

export async function fetchEvent(id: string) {
  const response = await request(`/events/${encodeURIComponent(id)}`);
  return EventDetailResponseSchema.parse(await response.json()).event;
}

export async function fetchSeatMap(id: string) {
  const response = await request(`/events/${encodeURIComponent(id)}/seats`);
  return SeatMapResponseSchema.parse(await response.json());
}

export async function fetchActiveHold(eventId: string): Promise<Reservation | null> {
  const response = await request(`/reservations/active?eventId=${encodeURIComponent(eventId)}`, undefined, true);
  if (response.status === 404) return null;
  return ReservationResponseSchema.parse(await response.json()).reservation;
}

export async function createHold(eventId: string, seatIds: string[]) {
  const body: CreateHoldRequest = { eventId, seatIds };
  const response = await request('/reservations', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return ReservationResponseSchema.parse(await response.json()).reservation;
}

export async function releaseHold(id: string) {
  await request(`/reservations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function payReservation(id: string, key: string) {
  const response = await request(`/reservations/${encodeURIComponent(id)}/pay`, {
    method: 'POST', headers: { [IDEMPOTENCY_KEY_HEADER]: key },
  });
  return ReservationResponseSchema.parse(await response.json()).reservation;
}

export async function fetchReservation(id: string): Promise<Reservation | null> {
  const response = await request(`/reservations/${encodeURIComponent(id)}`, undefined, true);
  if (response.status === 404) return null;
  return ReservationResponseSchema.parse(await response.json()).reservation;
}
