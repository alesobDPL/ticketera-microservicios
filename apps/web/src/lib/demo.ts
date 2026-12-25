import {
  ApiErrorSchema,
  DemoFaultResponseSchema,
  ReservationResponseSchema,
  type DemoFault,
  type DemoFaultState,
  type Reservation,
} from '@ticketera/contracts';

async function request(path: string, init?: RequestInit) {
  const response = await fetch(`/api${path}`, { credentials: 'same-origin', cache: 'no-store', ...init });
  if (response.ok) return response;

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

export async function setDemoFault(mode: DemoFault): Promise<DemoFaultState> {
  const response = await request('/demo/faults', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  return DemoFaultResponseSchema.parse(await response.json()).fault;
}

export async function expireReservation(id: string): Promise<Reservation> {
  const response = await request(`/demo/reservations/${encodeURIComponent(id)}/expire`, { method: 'POST' });
  return ReservationResponseSchema.parse(await response.json()).reservation;
}
