import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
import type { INestApplication } from '@nestjs/common';
import {
  CORRELATION_HEADER,
  EventListResponseSchema,
  isCorrelationId,
  type CatalogEventList,
} from '@ticketera/contracts';
import request from 'supertest';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';

const venue = { id: randomUUID(), name: 'Teatro Central', city: 'Santiago' };
const catalog: CatalogEventList = {
  events: [4, 1, 3, 2].map((day) => ({
    id: randomUUID(),
    name: `Evento ${day}`,
    startsAt: `2028-01-0${day}T20:00:00-03:00`,
    priceClp: 18000,
    featured: day === 1,
    venue,
  })),
};
const unavailable = {
  error: {
    code: 'catalog_unavailable',
    message: 'El catálogo no está disponible.',
  },
};

function sendCatalog(response: Parameters<RequestListener>[1]) {
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(catalog));
}

describe('GET /events', () => {
  let app: INestApplication | undefined;
  let upstream: Server | undefined;

  async function stopUpstream() {
    if (!upstream) return;
    const server = upstream;
    upstream = undefined;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  }

  async function startGateway(handler: RequestListener, timeoutMs = '2000') {
    const server = createServer(handler);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    upstream = server;
    const { port } = server.address() as AddressInfo;
    app = await createApp(
      readConfig({
        DATABASE_URL: 'postgres://gateway:demo@127.0.0.1:5432/gateway_db',
        REDIS_URL: 'redis://127.0.0.1:6379',
        EVENTOS_URL: `http://127.0.0.1:${port}`,
        EVENTOS_TIMEOUT_MS: timeoutMs,
        LOG_LEVEL: 'silent',
      }),
    );
    await app.init();
    return request(app.getHttpServer());
  }

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await stopUpstream();
  });

  it('devuelve cuatro eventos en el mismo orden y con disponibilidad nula', async () => {
    const gateway = await startGateway((_request, response) =>
      sendCatalog(response),
    );
    const response = await gateway.get('/events').expect(200);

    expect(EventListResponseSchema.parse(response.body)).toEqual({
      events: catalog.events.map((event) => ({ ...event, availability: null })),
    });
    expect(response.headers).not.toHaveProperty('x-powered-by');
  });

  it('envía a eventos el mismo correlation id que devuelve al cliente', async () => {
    let forwardedId: string | string[] | undefined;
    let forwardedPath: string | undefined;
    const gateway = await startGateway((request, response) => {
      forwardedId = request.headers[CORRELATION_HEADER];
      forwardedPath = request.url;
      sendCatalog(response);
    });
    const response = await gateway.get('/events').expect(200);

    expect(forwardedPath).toBe('/events');
    expect(isCorrelationId(forwardedId)).toBe(true);
    expect(response.headers[CORRELATION_HEADER]).toBe(forwardedId);
  });

  it('genera un correlation id nuevo aunque el cliente envíe uno', async () => {
    const gateway = await startGateway((_request, response) =>
      sendCatalog(response),
    );
    const clientId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
    const first = await gateway
      .get('/events')
      .set(CORRELATION_HEADER, clientId)
      .expect(200);
    const second = await gateway
      .get('/events')
      .set(CORRELATION_HEADER, 'x'.repeat(300))
      .expect(200);

    expect(isCorrelationId(first.headers[CORRELATION_HEADER])).toBe(true);
    expect(isCorrelationId(second.headers[CORRELATION_HEADER])).toBe(true);
    expect(first.headers[CORRELATION_HEADER]).not.toBe(clientId);
    expect(second.headers[CORRELATION_HEADER]).not.toBe(
      first.headers[CORRELATION_HEADER],
    );
  });

  it('responde 503 si eventos devuelve 500', async () => {
    const gateway = await startGateway((_request, response) => {
      response.writeHead(500).end();
    });
    await gateway.get('/events').expect(503, unavailable);
  });

  it('responde 503 en menos de un segundo si eventos nunca responde', async () => {
    const gateway = await startGateway(() => {}, '200');
    const startedAt = performance.now();

    await gateway
      .get('/events')
      .timeout({ deadline: 1000 })
      .expect(503, unavailable);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it('responde 503 si el catálogo no cumple el contrato', async () => {
    const gateway = await startGateway((_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ events: [{ id: 'x' }] }));
    });
    await gateway.get('/events').expect(503, unavailable);
  });

  it('responde 503 si la conexión con eventos es rechazada', async () => {
    const gateway = await startGateway((_request, response) =>
      sendCatalog(response),
    );
    await stopUpstream();
    await gateway.get('/events').expect(503, unavailable);
  });
});
