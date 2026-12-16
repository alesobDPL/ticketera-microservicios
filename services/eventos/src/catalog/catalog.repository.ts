import { Injectable } from '@nestjs/common';
import {
  CatalogEventListSchema,
  type CatalogEventList,
} from '@ticketera/contracts';
import { CatalogDatabase } from '../db/database';

@Injectable()
export class CatalogRepository {
  constructor(private readonly db: CatalogDatabase) {}

  async listEvents(): Promise<CatalogEventList> {
    const rows = await this.db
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
      ])
      .orderBy('events.starts_at', 'asc')
      .orderBy('events.id', 'asc')
      .execute();

    return CatalogEventListSchema.parse({
      events: rows.map((row) => ({
        id: row.id,
        name: row.name,
        startsAt: row.starts_at.toISOString(),
        priceClp: row.price_clp,
        featured: row.featured,
        venue: { id: row.venue_id, name: row.venue_name, city: row.venue_city },
      })),
    });
  }
}
