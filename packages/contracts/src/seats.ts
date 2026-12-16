import { z } from 'zod';
import { CatalogEventSchema, EventSummarySchema } from './api';

export const FEW_LEFT_RATIO = 0.15;
export const SeatStatusSchema = z.enum(['available', 'held', 'sold']);

const LayoutSchema = z.object({
  rows: z.array(z.string()),
  seatsPerRow: z.int(),
  aisleAfter: z.int(),
});

const SeatSchema = z.object({
  seatId: z.string(),
  row: z.string(),
  number: z.int(),
  label: z.string(),
});

export const CatalogEventDetailSchema = z.object({
  event: CatalogEventSchema,
  layout: LayoutSchema,
  seats: z.array(SeatSchema),
});

export const SeatStatesSchema = z.object({
  eventId: z.uuid(),
  seats: z.array(
    SeatSchema.pick({ seatId: true }).extend({ status: SeatStatusSchema }),
  ),
});

export const AvailabilityCountsSchema = z.object({
  events: z.array(
    z.object({ eventId: z.uuid(), total: z.int(), available: z.int() }),
  ),
});

export const EventDetailResponseSchema = z.object({
  event: EventSummarySchema,
});

export const SeatMapResponseSchema = z.object({
  eventId: z.uuid(),
  layout: LayoutSchema,
  seats: z.array(SeatSchema.extend({ status: SeatStatusSchema })),
});

export type SeatStatus = z.infer<typeof SeatStatusSchema>;
export type CatalogEventDetail = z.infer<typeof CatalogEventDetailSchema>;
export type SeatStates = z.infer<typeof SeatStatesSchema>;
export type AvailabilityCounts = z.infer<typeof AvailabilityCountsSchema>;
export type EventDetailResponse = z.infer<typeof EventDetailResponseSchema>;
export type SeatMapResponse = z.infer<typeof SeatMapResponseSchema>;
