import { Injectable } from '@nestjs/common';
import {
  CatalogEventDetailSchema,
  CatalogEventListSchema,
  type CatalogEvent,
  type CatalogEventDetail,
  type CatalogEventList,
} from '@ticketera/contracts';
import type { InferResult } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { CatalogDatabase } from '../db/database';

function selectEvents(db: CatalogDatabase) {
  return db
    .selectFrom('events')
    .innerJoin('venues', 'venues.id', 'events.venue_id')
    .select([
      'events.id',
      'events.name',
      'events.starts_at',
      'events.price_clp',
      'events.featured',
      'venues.id as venue_id',
      'venues.name as venue_name',
      'venues.city as venue_city',
    ]);
}

function toCatalogEvent(
  row: InferResult<ReturnType<typeof selectEvents>>[number],
): CatalogEvent {
  return {
    id: row.id,
    name: row.name,
    startsAt: row.starts_at.toISOString(),
    priceClp: row.price_clp,
    featured: row.featured,
    venue: { id: row.venue_id, name: row.venue_name, city: row.venue_city },
  };
}

@Injectable()
export class CatalogRepository {
  constructor(private readonly db: CatalogDatabase) {}

  async listEvents(): Promise<CatalogEventList> {
    const rows = await selectEvents(this.db)
      .orderBy('events.starts_at', 'asc')
      .orderBy('events.id', 'asc')
      .execute();

    return CatalogEventListSchema.parse({ events: rows.map(toCatalogEvent) });
  }

  async getEventDetail(id: string): Promise<CatalogEventDetail | null> {
    const result = await selectEvents(this.db)
      .select('venues.aisle_after')
      .select(({ selectFrom }) =>
        jsonArrayFrom(
          selectFrom('seats')
            .select(['seat_id as seatId', 'row', 'number', 'label'])
            .whereRef('seats.venue_id', '=', 'venues.id')
            .orderBy('seats.row')
            .orderBy('seats.number'),
        ).as('seats'),
      )
      .where('events.id', '=', id)
      .executeTakeFirst();
    if (!result) {
      return null;
    }

    const { seats } = result;
    return CatalogEventDetailSchema.parse({
      event: toCatalogEvent(result),
      layout: {
        rows: [...new Set(seats.map(({ row }) => row))],
        seatsPerRow: seats.reduce(
          (max, { number }) => Math.max(max, number),
          0,
        ),
        aisleAfter: result.aisle_after,
      },
      seats,
    });
  }
}
