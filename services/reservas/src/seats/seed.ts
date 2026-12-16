import { readFile } from 'node:fs/promises';
import { CatalogSeedSchema, venueSeats } from '@ticketera/contracts';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db/database';

export async function seedSeats(
  db: Kysely<Database>,
  seedFile: string,
): Promise<{ inserted: number }> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(seedFile, 'utf8'));
  } catch (error) {
    throw new Error(`No se pudo leer el seed de catálogo en ${seedFile}`, {
      cause: error,
    });
  }

  const result = CatalogSeedSchema.safeParse(data);
  if (!result.success) {
    throw new Error(
      `Seed de catálogo inválido en ${seedFile}: ${z.prettifyError(result.error)}`,
    );
  }

  const { venues, events } = result.data;
  const seatsByVenue = new Map(
    venues.map((venue) => [venue.id, venueSeats(venue)]),
  );

  return db.transaction().execute(async (transaction) => {
    let inserted = 0;
    for (const event of events) {
      const seats = seatsByVenue.get(event.venueId);
      if (!seats?.length) continue;

      const status = event.seededSoldOut ? 'sold' : 'available';
      const result = await transaction
        .insertInto('event_seats')
        .values(
          seats.map(({ seatId, label }) => ({
            event_id: event.id,
            seat_id: seatId,
            label,
            status,
          })),
        )
        .onConflict((conflict) =>
          conflict.columns(['event_id', 'seat_id']).doNothing(),
        )
        .executeTakeFirst();
      inserted += Number(result.numInsertedOrUpdatedRows ?? 0n);
    }
    return { inserted };
  });
}
