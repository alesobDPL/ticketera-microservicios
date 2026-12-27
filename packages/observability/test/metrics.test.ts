import 'reflect-metadata';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  Controller,
  Get,
  Module,
  Param,
  RequestMethod,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  createServiceMetrics,
  SERVICE_METRICS,
  startMetricsServer,
  type ServiceMetrics,
} from '../src';

const reservationId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-/i;

let slowStarted: () => void = () => undefined;

@Controller()
class ProbeController {
  @Get('reservations/:id')
  reservation(@Param('id') id: string) {
    return { id };
  }

  @Get(['health/live', 'health/ready'])
  health() {
    return { status: 'up' };
  }

  @Get('demo/stream')
  stream() {
    return {};
  }

  @Get('slow')
  slow() {
    slowStarted();
    return new Promise(() => undefined);
  }
}

const passThrough = (_request: unknown, _response: unknown, next: () => void) =>
  next();

// Los dos montajes sobre todas las rutas que hay en los servicios: el de
// `gateway`, que mientras corre deja la URL del pedido en `request.baseUrl`, y
// el de `nestjs-pino` (con método explícito), cuyo comodín Express deja en
// `request.route` si nada más calza.
@Module({ controllers: [ProbeController] })
class ProbeModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(passThrough).forRoutes('{*path}');
    consumer
      .apply(passThrough)
      .forRoutes({ path: '/{*splat}', method: RequestMethod.ALL });
  }
}

async function createProbeApp(metrics: ServiceMetrics) {
  const module = await Test.createTestingModule({
    imports: [ProbeModule],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  app.use(metrics.httpMiddleware);
  await app.init();
  return app;
}

function samples(body: string, name: string) {
  return body
    .split('\n')
    .filter(
      (line) => line.startsWith(`${name}{`) || line.startsWith(`${name} `),
    )
    .map((line) => ({
      labels: Object.fromEntries(
        [...line.matchAll(/(\w+)="([^"]*)"/g)].map((match) => [
          match[1],
          match[2],
        ]),
      ),
      value: Number(line.slice(line.lastIndexOf(' ') + 1)),
    }));
}

async function requestCounts(metrics: ServiceMetrics) {
  const { body } = await metrics.render();
  return samples(body, 'http_request_duration_seconds_count');
}

test('expone el token de Nest', () => {
  expect(typeof SERVICE_METRICS).toBe('symbol');
});

describe('pedidos HTTP', () => {
  test('la ruta es el patrón, sin UUID ni query string', async () => {
    const metrics = createServiceMetrics({ service: 'reservas' });
    const app = await createProbeApp(metrics);
    try {
      await request(app.getHttpServer())
        .get(`/reservations/${reservationId}?userId=${reservationId}`)
        .expect(200);

      expect(await requestCounts(metrics)).toEqual([
        {
          labels: {
            service: 'reservas',
            method: 'GET',
            route: '/reservations/:id',
            status_code: '200',
          },
          value: 1,
        },
      ]);
      const { body } = await metrics.render();
      expect(body).not.toMatch(uuidPattern);
      expect(body).not.toContain('userId');
      expect(
        samples(body, 'http_request_duration_seconds_bucket')
          .map((sample) => sample.labels.le)
          .join(' '),
      ).toBe('0.005 0.01 0.025 0.05 0.1 0.25 0.5 1 2.5 5 +Inf');
    } finally {
      await app.close();
    }
  });

  test('una ruta desconocida sale como unmatched', async () => {
    const metrics = createServiceMetrics({ service: 'gateway' });
    const app = await createProbeApp(metrics);
    try {
      await request(app.getHttpServer())
        .get(`/nada/${reservationId}`)
        .expect(404);

      expect(await requestCounts(metrics)).toEqual([
        expect.objectContaining({
          labels: expect.objectContaining({
            route: 'unmatched',
            status_code: '404',
          }),
          value: 1,
        }),
      ]);
      const { body } = await metrics.render();
      expect(body).not.toContain('/nada');
      expect(body).not.toMatch(uuidPattern);
    } finally {
      await app.close();
    }
  });

  test('no cuenta /health ni las rutas ignoradas', async () => {
    const metrics = createServiceMetrics({
      service: 'gateway',
      ignoreRoutes: ['/demo/stream'],
    });
    const app = await createProbeApp(metrics);
    try {
      const client = request(app.getHttpServer());
      await client.get('/health/ready').expect(200);
      await client.get('/health/live').expect(200);
      await client.get('/demo/stream?x=1').expect(200);

      expect(await requestCounts(metrics)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('un cliente que corta cuenta una vez como aborted', async () => {
    const metrics = createServiceMetrics({ service: 'pasarela-simulada' });
    const app = await createProbeApp(metrics);
    try {
      await app.listen(0, '127.0.0.1');
      const { port } = app.getHttpServer().address() as AddressInfo;
      const started = new Promise<void>((resolve) => (slowStarted = resolve));
      const pending = httpRequest({ port, host: '127.0.0.1', path: '/slow' });
      pending.on('error', () => undefined);
      pending.end();
      await started;
      pending.destroy();

      let counts = await requestCounts(metrics);
      for (let attempt = 0; counts.length === 0 && attempt < 100; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        counts = await requestCounts(metrics);
      }
      expect(counts).toEqual([
        expect.objectContaining({
          labels: expect.objectContaining({
            route: '/slow',
            status_code: 'aborted',
          }),
          value: 1,
        }),
      ]);
    } finally {
      await app.close();
    }
  });
});

describe('mensajes y gauges', () => {
  test('cada registro es independiente', async () => {
    const first = createServiceMetrics({ service: 'pagos' });
    const second = createServiceMetrics({ service: 'pagos' });
    const { onMessage } = first;
    const observation = {
      queue: 'pagos.commands',
      type: 'payments.charge',
      outcome: 'processed',
    };
    onMessage(observation);
    onMessage(observation);

    expect(
      samples((await first.render()).body, 'ticketera_messages_total'),
    ).toEqual([{ labels: { service: 'pagos', ...observation }, value: 2 }]);
    expect(
      samples((await second.render()).body, 'ticketera_messages_total'),
    ).toEqual([]);
  });

  test('omite el gauge que falla o tarda y entrega el resto', async () => {
    const warn = jest.fn();
    const metrics = createServiceMetrics({
      service: 'reservas',
      logger: { warn },
    });
    metrics.gauge({
      name: 'broken_gauge',
      help: 'falla',
      read: () => Promise.reject(new Error('sin base')),
    });
    metrics.gauge({
      name: 'throwing_gauge',
      help: 'lanza',
      read: () => {
        throw new Error('sin base');
      },
    });
    metrics.gauge({
      name: 'slow_gauge',
      help: 'no responde',
      read: () => new Promise(() => undefined),
    });
    metrics.gauge({
      name: 'ticketera_active_holds',
      help: 'retenciones',
      labelNames: ['status'],
      read: () => [
        { labels: { status: 'HELD' }, value: 3 },
        { labels: { status: 'PAYMENT_PENDING' }, value: 0 },
      ],
    });

    const { body, contentType } = await metrics.render();

    expect(contentType).toContain('text/plain');
    expect(body).not.toMatch(/broken_gauge|throwing_gauge|slow_gauge/);
    expect(samples(body, 'ticketera_active_holds')).toEqual([
      { labels: { service: 'reservas', status: 'HELD' }, value: 3 },
      { labels: { service: 'reservas', status: 'PAYMENT_PENDING' }, value: 0 },
    ]);
    expect(warn).toHaveBeenCalledTimes(3);
  });
});

describe('servidor de métricas', () => {
  test('solo responde GET /metrics, en un puerto libre con port 0', async () => {
    const metrics = createServiceMetrics({ service: 'eventos' });
    expect((await metrics.render()).body).not.toContain('process_cpu');
    const server = await startMetricsServer({
      metrics,
      port: 0,
      logger: { warn: jest.fn() },
    });
    try {
      expect(server.port).toBeGreaterThan(0);
      const client = request(`http://127.0.0.1:${server.port}`);

      const response = await client.get('/metrics').expect(200);
      expect(response.get('content-type')).toContain('text/plain');
      expect(response.text).toContain(
        'process_cpu_user_seconds_total{service="eventos"}',
      );
      await client.get('/').expect(404);
      await client.get('/metrics/x').expect(404);
      await client.post('/metrics').expect(404);
    } finally {
      await server.close();
    }
    const probe = httpRequest({ host: '127.0.0.1', port: server.port });
    probe.end();
    const [error] = (await once(probe, 'error')) as [NodeJS.ErrnoException];
    expect(error.code).toBe('ECONNREFUSED');
  });

  test('rechaza si el puerto está ocupado', async () => {
    const logger = { warn: jest.fn() };
    const first = await startMetricsServer({
      metrics: createServiceMetrics({ service: 'eventos' }),
      port: 0,
      logger,
    });
    try {
      await expect(
        startMetricsServer({
          metrics: createServiceMetrics({ service: 'eventos' }),
          port: first.port,
          logger,
        }),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      await first.close();
    }
  });
});
