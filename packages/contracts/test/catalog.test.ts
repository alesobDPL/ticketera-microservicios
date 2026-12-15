import { CatalogSeedSchema, VenueSeedSchema, venueSeats } from '../src';

const venue = {
  id: '0b6f3c1e-5a2d-4c8e-9f1a-7d2e4b6a8c01',
  name: 'Teatro Central',
  city: 'Santiago',
  rows: ['A', 'B'],
  seatsPerRow: 3,
  aisleAfter: 1,
};
const event = {
  id: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11',
  name: 'Gala de Verano',
  startsAt: '2028-01-22T20:00:00-03:00',
  venueId: venue.id,
  priceClp: 18000,
  featured: true,
  seededSoldOut: false,
};
const otherEvent = {
  ...event,
  id: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a12',
  featured: false,
};

test('enumera los asientos por fila y número en el orden del recinto', () => {
  const seats = venueSeats(venue);

  expect(seats.map((seat) => seat.seatId)).toEqual([
    'A1',
    'A2',
    'A3',
    'B1',
    'B2',
    'B3',
  ]);
  expect(seats.at(-1)).toEqual({
    seatId: 'B3',
    row: 'B',
    number: 3,
    label: 'B3',
  });
});

test('rechaza un pasillo más allá del último asiento', () => {
  expect(VenueSeedSchema.safeParse({ ...venue, aisleAfter: 4 }).success).toBe(
    false,
  );
});

test('rechaza un evento cuyo recinto no existe', () => {
  expect(
    CatalogSeedSchema.safeParse({
      venues: [venue],
      events: [{ ...event, venueId: otherEvent.id }],
    }).success,
  ).toBe(false);
});

test('rechaza recintos con el mismo id', () => {
  expect(
    CatalogSeedSchema.safeParse({ venues: [venue, venue], events: [event] })
      .success,
  ).toBe(false);
});

test('rechaza eventos con el mismo id', () => {
  expect(
    CatalogSeedSchema.safeParse({
      venues: [venue],
      events: [event, { ...otherEvent, id: event.id }],
    }).success,
  ).toBe(false);
});

test('rechaza más de un evento destacado', () => {
  expect(
    CatalogSeedSchema.safeParse({
      venues: [venue],
      events: [event, { ...otherEvent, featured: true }],
    }).success,
  ).toBe(false);
});
