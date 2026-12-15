import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CatalogSeedSchema, venueSeats } from '../src';

test('el seed cumple el esquema y coincide con el catálogo aprobado', () => {
  const seedPath = resolve(__dirname, '../../../infra/seed/catalog.json');
  const contents: unknown = JSON.parse(readFileSync(seedPath, 'utf8'));
  const seed = CatalogSeedSchema.parse(contents);
  const venueId = '0b6f3c1e-5a2d-4c8e-9f1a-7d2e4b6a8c01';

  expect(contents).toEqual({
    venues: [
      {
        id: venueId,
        name: 'Teatro Central',
        city: 'Santiago',
        rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
        seatsPerRow: 14,
        aisleAfter: 7,
      },
    ],
    events: [
      {
        id: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11',
        name: 'Gala de Verano',
        startsAt: '2028-01-22T20:00:00-03:00',
        venueId,
        priceClp: 18000,
        featured: true,
        seededSoldOut: false,
      },
      {
        id: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a12',
        name: 'Festival Rock del Sur',
        startsAt: '2028-02-12T18:00:00-03:00',
        venueId,
        priceClp: 25000,
        featured: false,
        seededSoldOut: false,
      },
      {
        id: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a13',
        name: 'Stand-up: Humor de Oficina',
        startsAt: '2028-01-28T21:00:00-03:00',
        venueId,
        priceClp: 12000,
        featured: false,
        seededSoldOut: false,
      },
      {
        id: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a14',
        name: 'Noche de Jazz en el Puerto',
        startsAt: '2028-02-13T20:30:00-03:00',
        venueId,
        priceClp: 15000,
        featured: false,
        seededSoldOut: true,
      },
    ],
  });
  expect(venueSeats(seed.venues[0])).toHaveLength(112);
});
