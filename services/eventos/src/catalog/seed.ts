import { readFile } from 'node:fs/promises';
import {
  CatalogSeedSchema,
  type CatalogSeed,
  venueSeats,
} from '@ticketera/contracts';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db/database';

async function readSeed(seedFilePath: string): Promise<CatalogSeed> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(seedFilePath, 'utf8'));
  } catch (error) {
    throw new Error(`No se pudo leer el seed de catálogo en ${seedFilePath}`, {
      cause: error,
    });
  }

  const result = CatalogSeedSchema.safeParse(data);
  if (!result.success) {
    throw new Error(
      `Seed de catálogo inválido en ${seedFilePath}: ${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}

export async function seedCatalog(
  db: Kysely<Database>,
  seedFilePath: string,
): Promise<{ venues: number; events: number; seats: number }> {
  const catalog = await readSeed(seedFilePath);
  return db.transaction().execute(async (transaction) => {
    let seatCount = 0;
    for (const venue of catalog.venues) {
      const venueRow = {
        name: venue.name,
        city: venue.city,
        aisle_after: venue.aisleAfter,
      };
      await transaction
        .insertInto('venues')
        .values({ id: venue.id, ...venueRow })
        .onConflict((conflict) => conflict.column('id').doUpdateSet(venueRow))
        .execute();

      const seats = venueSeats(venue).map(({ seatId, row, number, label }) => ({
        venue_id: venue.id,
        seat_id: seatId,
        row,
        number,
        label,
      }));
      if (seats.length > 0) {
        await transaction
          .insertInto('seats')
          .values(seats)
          .onConflict((conflict) =>
            conflict
              .columns(['venue_id', 'seat_id'])
              .doUpdateSet(({ ref }) => ({
                row: ref('excluded.row'),
                number: ref('excluded.number'),
                label: ref('excluded.label'),
              })),
          )
          .execute();
      }
      seatCount += seats.length;
    }

    for (const event of catalog.events) {
      const eventRow = {
        name: event.name,
        starts_at: new Date(event.startsAt),
        venue_id: event.venueId,
        price_clp: event.priceClp,
        featured: event.featured,
      };
      await transaction
        .insertInto('events')
        .values({ id: event.id, ...eventRow })
        .onConflict((conflict) => conflict.column('id').doUpdateSet(eventRow))
        .execute();
    }

    return {
      venues: catalog.venues.length,
      events: catalog.events.length,
      seats: seatCount,
    };
  });
}
