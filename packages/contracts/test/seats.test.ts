import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CatalogEventDetailSchema,
  CatalogSeedSchema,
  SeatMapResponseSchema,
  venueSeats,
} from '../src';

const contents: unknown = JSON.parse(
  readFileSync(resolve(__dirname, '../../../infra/seed/catalog.json'), 'utf8'),
);
const { venues, events } = CatalogSeedSchema.parse(contents);
const venue = venues[0];
const gala = events[0];
const layout = {
  rows: venue.rows,
  seatsPerRow: venue.seatsPerRow,
  aisleAfter: venue.aisleAfter,
};
const seats = venueSeats(venue);
const seatMap = {
  eventId: gala.id,
  layout,
  seats: [
    { ...seats[0], status: 'available' },
    { ...seats[1], status: 'held' },
    { ...seats[2], status: 'sold' },
  ],
};

test('acepta un plano con asientos disponibles, retenidos y vendidos', () => {
  expect(SeatMapResponseSchema.parse(seatMap)).toEqual(seatMap);
});

test('rechaza mine como estado de un asiento', () => {
  const result = SeatMapResponseSchema.safeParse({
    ...seatMap,
    seats: [{ ...seats[0], status: 'mine' }],
  });
  expect(result.success).toBe(false);
});

test('acepta el detalle de Gala de Verano con sus 112 asientos', () => {
  const detail = {
    event: {
      id: gala.id,
      name: gala.name,
      startsAt: gala.startsAt,
      priceClp: gala.priceClp,
      featured: gala.featured,
      venue: { id: venue.id, name: venue.name, city: venue.city },
    },
    layout,
    seats,
  };
  expect(seats).toHaveLength(112);
  expect(CatalogEventDetailSchema.parse(detail)).toEqual(detail);
});
