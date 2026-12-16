import type { EventSummary } from '@ticketera/contracts';
import catalog from '../../../../infra/seed/catalog.json';

const [venue] = catalog.venues;

export const seedEvents: EventSummary[] = catalog.events.map((event) => ({
  id: event.id,
  name: event.name,
  startsAt: event.startsAt,
  priceClp: event.priceClp,
  featured: event.featured,
  venue: { id: venue.id, name: venue.name, city: venue.city },
  availability: null,
}));
