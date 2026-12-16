import { z } from 'zod';
import { EventSeedSchema, VenueSeedSchema } from './catalog';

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
  error: z.object({ code: z.string(), message: z.string() }),
});

export type Availability = z.infer<typeof AvailabilitySchema>;
export type VenueSummary = z.infer<typeof VenueSummarySchema>;
export type CatalogEvent = z.infer<typeof CatalogEventSchema>;
export type CatalogEventList = z.infer<typeof CatalogEventListSchema>;
export type EventSummary = z.infer<typeof EventSummarySchema>;
export type EventListResponse = z.infer<typeof EventListResponseSchema>;
export type ApiError = z.infer<typeof ApiErrorSchema>;
