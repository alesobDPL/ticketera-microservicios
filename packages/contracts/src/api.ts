import { z } from 'zod';
import { EventSeedSchema, VenueSeedSchema } from './catalog';
import { ReservationStatusSchema } from './reservations';

export const AvailabilitySchema = z.enum(['available', 'few_left', 'sold_out']);
export const VenueSummarySchema = z.object({
  id: VenueSeedSchema.shape.id,
  name: VenueSeedSchema.shape.name,
  city: VenueSeedSchema.shape.city,
});

export const CatalogEventSchema = EventSeedSchema.pick({
  id: true,
  name: true,
  startsAt: true,
  priceClp: true,
  featured: true,
}).extend({ venue: VenueSummarySchema });

export const CatalogEventListSchema = z.object({
  events: z.array(CatalogEventSchema),
});
export const EventSummarySchema = CatalogEventSchema.extend({
  availability: AvailabilitySchema.nullable(),
});
export const EventListResponseSchema = z.object({
  events: z.array(EventSummarySchema),
});
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    seats: z.array(z.string()).optional(),
    reservationId: z.uuid().optional(),
    status: ReservationStatusSchema.optional(),
    retryAfterSeconds: z.int().optional(),
  }),
});

export const ERROR_CODES = {
  invalid_request: { status: 400, message: 'La solicitud no es válida.' },
  idempotency_key_required: {
    status: 400,
    message: 'Para iniciar el pago necesitas una clave de idempotencia válida.',
  },
  invalid_seats: {
    status: 400,
    message: 'Algunos asientos no existen en este evento.',
  },
  unauthorized: { status: 401, message: 'Tu sesión terminó.' },
  invalid_credentials: {
    status: 401,
    message: 'Correo o contraseña incorrectos.',
  },
  event_not_found: { status: 404, message: 'No encontramos el evento.' },
  reservation_not_found: { status: 404, message: 'No encontramos la reserva.' },
  ticket_not_found: { status: 404, message: 'No encontramos la entrada.' },
  not_found: { status: 404, message: 'No encontramos lo que buscas.' },
  seats_unavailable: {
    status: 409,
    message: 'Esos asientos ya no están disponibles.',
  },
  active_hold_exists: {
    status: 409,
    message: 'Ya tienes una retención activa en este evento.',
  },
  reservation_not_held: {
    status: 409,
    message: 'La reserva ya no está retenida.',
  },
  reservation_expired: {
    status: 409,
    message: 'Tu reserva venció. Vuelve a seleccionar tus asientos.',
  },
  payment_already_started: {
    status: 409,
    message: 'El pago de esta reserva ya se inició.',
  },
  rate_limited: {
    status: 429,
    message: 'Demasiados intentos. Prueba de nuevo en N s.',
  },
  guest_limit_reached: {
    status: 429,
    message:
      'Hoy ya entraron muchos invitados desde tu conexión. Prueba de nuevo mañana.',
  },
  ip_seat_limit: {
    status: 409,
    message:
      'Desde tu conexión ya hay muchos asientos retenidos o comprados. Suelta una retención o prueba más tarde.',
  },
  limits_unavailable: {
    status: 503,
    message: 'No podemos atender tu solicitud ahora. Prueba de nuevo.',
  },
  reservations_unavailable: {
    status: 503,
    message: 'Las reservas no están disponibles. Prueba de nuevo.',
  },
  tickets_unavailable: {
    status: 503,
    message: 'No pudimos cargar tus entradas. Prueba de nuevo.',
  },
  reservation_not_expirable: {
    status: 409,
    message: 'Esta reserva ya no se puede vencer.',
  },
  demo_stream_limit: {
    status: 429,
    message: 'Tienes demasiadas consolas abiertas. Cierra una pestaña.',
  },
  demo_unavailable: {
    status: 503,
    message: 'El modo demo no está disponible. Prueba de nuevo.',
  },
} as const;

export type Availability = z.infer<typeof AvailabilitySchema>;
export type VenueSummary = z.infer<typeof VenueSummarySchema>;
export type CatalogEvent = z.infer<typeof CatalogEventSchema>;
export type CatalogEventList = z.infer<typeof CatalogEventListSchema>;
export type EventSummary = z.infer<typeof EventSummarySchema>;
export type EventListResponse = z.infer<typeof EventListResponseSchema>;
export type ApiError = z.infer<typeof ApiErrorSchema>;
