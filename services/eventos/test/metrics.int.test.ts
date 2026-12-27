import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { CatalogEventListSchema } from '@ticketera/contracts';
import { SERVICE_METRICS, type ServiceMetrics } from '@ticketera/observability';
import { seedCatalog } from '../src/catalog/seed';
import { readConfig } from '../src/config';
import { CatalogDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

const seedFile = join(__dirname, '../../../infra/seed/catalog.json');

describe('Métricas de eventos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let app: NestExpressApplication | undefined;
  let url: string;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withDatabase('eventos_db')
      .start();
    const config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      SEED_FILE: seedFile,
      LOG_LEVEL: 'silent',
    });
    app = await createApp(config);
    const db = app.get(CatalogDatabase);
    await migrateDatabase(db);
    await seedCatalog(db, config.SEED_FILE);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await postgres?.stop();
    }
  });

  /** La medición se registra al cerrar la respuesta, algo después del `fetch`. */
  async function bodyWith(route: string): Promise<string> {
    const metrics = app!.get<ServiceMetrics>(SERVICE_METRICS);
    const deadline = Date.now() + 10_000;
    do {
      const { body } = await metrics.render();
      if (body.includes(`route="${route}"`)) return body;
      await delay(25);
    } while (Date.now() < deadline);
    throw new Error(`No se midió la ruta ${route}`);
  }

  const count = (body: string, route: string) =>
    body
      .split('\n')
      .find(
        (line) =>
          line.startsWith('http_request_duration_seconds_count{') &&
          line.includes(`route="${route}"`) &&
          line.includes('status_code="200"') &&
          line.includes('service="eventos"'),
      )
      ?.split(' ')
      .at(-1);

  it('mide los pedidos HTTP por el patrón de la ruta y no expone /metrics en la API', async () => {
    const list = await fetch(new URL('/events', url));
    expect(list.status).toBe(200);
    const { events } = CatalogEventListSchema.parse(await list.json());
    const id = events[0]!.id;
    expect((await fetch(new URL(`/events/${id}`, url))).status).toBe(200);
    expect((await fetch(new URL('/metrics', url))).status).toBe(404);

    await bodyWith('/events');
    const body = await bodyWith('/events/:id');
    expect(count(body, '/events')).toBe('1');
    expect(count(body, '/events/:id')).toBe('1');
    // La etiqueta es un patrón: el id pedido nunca aparece.
    expect(body).not.toContain(id);
  });
});
