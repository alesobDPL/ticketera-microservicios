import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { CatalogSeedSchema } from '@ticketera/contracts';
import { seedCatalog } from '../src/catalog/seed';
import { CatalogDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';

jest.setTimeout(120_000);

const seedFile = join(__dirname, '../../../infra/seed/catalog.json');
const expected = { venues: 1, events: 4, seats: 112 };

let postgres: StartedPostgreSqlContainer | undefined;
let db: CatalogDatabase;

beforeAll(async () => {
  postgres = await new PostgreSqlContainer('postgres:16-alpine')
    .withDatabase('eventos_db')
    .start();
  db = new CatalogDatabase(postgres.getConnectionUri());
  await migrateDatabase(db);
});

afterAll(async () => {
  try {
    await db?.destroy();
  } finally {
    await postgres?.stop();
  }
});

async function counts() {
  const [venues, events, seats] = await Promise.all([
    db
      .selectFrom('venues')
      .select(({ fn }) => fn.countAll().as('count'))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('events')
      .select(({ fn }) => fn.countAll().as('count'))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('seats')
      .select(({ fn }) => fn.countAll().as('count'))
      .executeTakeFirstOrThrow(),
  ]);
  return {
    venues: Number(venues.count),
    events: Number(events.count),
    seats: Number(seats.count),
  };
}

async function catalogRows() {
  return Promise.all([
    db.selectFrom('venues').selectAll().orderBy('id').execute(),
    db.selectFrom('events').selectAll().orderBy('id').execute(),
    db
      .selectFrom('seats')
      .selectAll()
      .orderBy('venue_id')
      .orderBy('seat_id')
      .execute(),
  ]);
}

it('siembra el catálogo y puede repetirlo sin duplicar filas', async () => {
  expect(await counts()).toEqual({ venues: 0, events: 0, seats: 0 });
  expect(await seedCatalog(db, seedFile)).toEqual(expected);
  expect(await counts()).toEqual(expected);
  expect(await seedCatalog(db, seedFile)).toEqual(expected);
  expect(await counts()).toEqual(expected);
});

it('rechaza el seed con precio negativo y conserva todo el catálogo', async () => {
  await seedCatalog(db, seedFile);
  const before = await catalogRows();
  const directory = await mkdtemp(join(tmpdir(), 'eventos-seed-'));
  const invalidFile = join(directory, 'invalid.json');
  try {
    const seed = CatalogSeedSchema.parse(
      JSON.parse(await readFile(seedFile, 'utf8')),
    );
    seed.venues[0].name = 'Recinto que debe conservar su nombre';
    seed.events[3].priceClp = -1;
    await writeFile(invalidFile, JSON.stringify(seed));

    await expect(seedCatalog(db, invalidFile)).rejects.toThrow(invalidFile);
    await expect(seedCatalog(db, invalidFile)).rejects.toThrow('priceClp');
    expect(await catalogRows()).toEqual(before);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
