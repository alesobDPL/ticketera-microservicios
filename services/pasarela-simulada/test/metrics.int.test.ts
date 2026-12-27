import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  DEMO_FAULT_HEADER,
  IDEMPOTENCY_KEY_HEADER,
} from '@ticketera/contracts';
import { SERVICE_METRICS, type ServiceMetrics } from '@ticketera/observability';
import { ChargesStore } from '../src/charges/charges.store';
import { createApp } from '../src/main';

jest.setTimeout(30_000);

describe('Métricas de la pasarela simulada', () => {
  let app: NestExpressApplication | undefined;
  let url: string;

  beforeEach(async () => {
    // Sin RABBITMQ_URL: ni arrancar, ni cobrar ni medir dependen del broker.
    app = await createApp({ PORT: 4010, LOG_LEVEL: 'silent' });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  function charge(key: string, fault: string, signal?: AbortSignal) {
    return fetch(new URL('/charges', url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: key,
        [DEMO_FAULT_HEADER]: fault,
      },
      body: JSON.stringify({ amountClp: 1500 }),
      signal,
    });
  }

  async function eventually(
    read: () => boolean | Promise<boolean>,
    description: string,
  ): Promise<void> {
    const deadline = Date.now() + 10_000;
    do {
      if (await read()) return;
      await delay(10);
    } while (Date.now() < deadline);
    throw new Error(`Tiempo agotado al esperar ${description}`);
  }

  async function count(route: string, statusCode: string) {
    const metrics = app!.get<ServiceMetrics>(SERVICE_METRICS);
    const { body } = await metrics.render();
    const line = body
      .split('\n')
      .find(
        (candidate) =>
          candidate.startsWith('http_request_duration_seconds_count{') &&
          candidate.includes(`route="${route}"`) &&
          candidate.includes(`status_code="${statusCode}"`) &&
          candidate.includes('service="pasarela-simulada"'),
      );
    return line === undefined ? undefined : Number(line.split(' ').at(-1));
  }

  it('mide los pedidos HTTP por el patrón de la ruta y no expone /metrics en la API', async () => {
    const key = randomUUID();
    expect((await charge(key, 'none')).status).toBe(201);
    const voided = await fetch(new URL(`/charges/${key}/void`, url), {
      method: 'POST',
    });
    expect(voided.status).toBe(200);
    expect((await fetch(new URL('/metrics', url))).status).toBe(404);

    await eventually(
      async () => (await count('/charges', '201')) === 1,
      'el cobro medido',
    );
    await eventually(
      async () => (await count('/charges/:key/void', '200')) === 1,
      'la anulación medida',
    );
    const metrics = app!.get<ServiceMetrics>(SERVICE_METRICS);
    expect((await metrics.render()).body).not.toContain(key);
  });

  it('cuenta como aborted un cobro lento que el cliente corta', async () => {
    const store = app!.get(ChargesStore);
    const client = new AbortController();
    const pending = charge(randomUUID(), 'slow', client.signal);
    const rejected = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });
    // Se corta cuando el cobro ya está en curso, no antes de que llegue.
    await eventually(() => store.requestCount() === 1, 'el cobro en curso');
    client.abort();
    await rejected;

    await eventually(
      async () => (await count('/charges', 'aborted')) === 1,
      'el pedido cortado',
    );
    expect(await count('/charges', '201')).toBeUndefined();
  });
});
