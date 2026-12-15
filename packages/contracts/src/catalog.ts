import { z } from 'zod';

export const VenueSeedSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1),
    city: z.string().min(1),
    rows: z.array(
      z
        .string()
        .length(1)
        .regex(/^[A-Z]$/),
    ),
    seatsPerRow: z.int().min(1).max(50),
    aisleAfter: z.int().nonnegative(),
  })
  .refine(({ seatsPerRow, aisleAfter }) => aisleAfter <= seatsPerRow, {
    path: ['aisleAfter'],
    message: 'El pasillo no puede quedar después del último asiento',
  })
  .refine(({ rows }) => new Set(rows).size === rows.length, {
    path: ['rows'],
    message: 'Las filas del recinto deben ser únicas',
  });

export const EventSeedSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  startsAt: z.iso.datetime({ offset: true }),
  venueId: z.uuid(),
  priceClp: z.int().positive(),
  featured: z.boolean(),
  seededSoldOut: z.boolean(),
});

export const CatalogSeedSchema = z
  .object({
    venues: z.array(VenueSeedSchema).min(1),
    events: z.array(EventSeedSchema).min(1),
  })
  .superRefine(({ venues, events }, context) => {
    const venueIds = new Set(venues.map(({ id }) => id));
    if (venueIds.size !== venues.length) {
      context.addIssue({
        code: 'custom',
        path: ['venues'],
        message: 'Los ids de los recintos deben ser únicos',
      });
    }

    const eventIds = new Set(events.map(({ id }) => id));
    if (eventIds.size !== events.length) {
      context.addIssue({
        code: 'custom',
        path: ['events'],
        message: 'Los ids de los eventos deben ser únicos',
      });
    }

    for (const [index, event] of events.entries()) {
      if (!venueIds.has(event.venueId)) {
        context.addIssue({
          code: 'custom',
          path: ['events', index, 'venueId'],
          message: 'El recinto del evento debe existir en el catálogo',
        });
      }
    }

    if (events.filter(({ featured }) => featured).length > 1) {
      context.addIssue({
        code: 'custom',
        path: ['events'],
        message: 'Solo puede haber un evento destacado',
      });
    }
  });

export type VenueSeed = z.infer<typeof VenueSeedSchema>;
export type EventSeed = z.infer<typeof EventSeedSchema>;
export type CatalogSeed = z.infer<typeof CatalogSeedSchema>;
export type SeatSeed = {
  seatId: string;
  row: string;
  number: number;
  label: string;
};

export function venueSeats(venue: VenueSeed): SeatSeed[] {
  return venue.rows.flatMap((row) =>
    Array.from({ length: venue.seatsPerRow }, (_, index) => {
      const number = index + 1;
      const label = `${row}${number}`;
      return { seatId: label, row, number, label };
    }),
  );
}
