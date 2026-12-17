import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CORRELATION_HEADER,
  DEMO_FAULT_HEADER,
  GatewayChargeResponseSchema,
  IDEMPOTENCY_KEY_HEADER,
} from '@ticketera/contracts';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ChargesStore } from '../src/charges/charges.store';
import { readConfig } from '../src/config';

describe('Pasarela simulada', () => {
  let app: INestApplication;
  let store: ChargesStore;
  let idempotencyKey: string;
  let correlationId: string;
  let logs: Record<string, unknown>[];

  beforeEach(async () => {
    idempotencyKey = randomUUID();
    correlationId = randomUUID();
    logs = [];
    const module = await Test.createTestingModule({
      imports: [
        AppModule.register(readConfig({}), {
          write(line) {
            logs.push(JSON.parse(line) as Record<string, unknown>);
          },
        }),
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    store = app.get(ChargesStore);
  });

  afterEach(async () => {
    await app?.close();
  });

  function charge() {
    return request(app.getHttpServer())
      .post('/charges')
      .set(IDEMPOTENCY_KEY_HEADER, idempotencyKey)
      .set(CORRELATION_HEADER, correlationId);
  }

  it('aprueba un cobro con none y conserva su respuesta al repetir la clave', async () => {
    const first = await charge()
      .set(DEMO_FAULT_HEADER, 'none')
      .send({ amountClp: 1500 })
      .expect(201)
      .expect(CORRELATION_HEADER, correlationId);

    expect(GatewayChargeResponseSchema.parse(first.body)).toEqual(first.body);
    expect(store.count()).toBe(1);
    await charge()
      .set(DEMO_FAULT_HEADER, 'none')
      .send({ amountClp: 1500 })
      .expect(201, first.body);
    expect(store.count()).toBe(1);
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'info',
        correlationId,
        idempotencyKey,
        result: 'approved',
      }),
    );
  });

  it('rechaza con fail sin guardar y permite cobrar después con la misma clave', async () => {
    await charge()
      .set(DEMO_FAULT_HEADER, 'fail')
      .send({ amountClp: 1500 })
      .expect(503);
    expect(store.count()).toBe(0);
    expect(logs).toContainEqual(
      expect.objectContaining({
        correlationId,
        idempotencyKey,
        result: 'rejected',
      }),
    );

    const response = await charge()
      .set(DEMO_FAULT_HEADER, 'none')
      .send({ amountClp: 1500 })
      .expect(201);
    expect(GatewayChargeResponseSchema.parse(response.body)).toEqual(
      response.body,
    );
    expect(store.count()).toBe(1);
  });

  it('aprueba con slow y registra el resultado como advertencia', async () => {
    const response = await charge()
      .set(DEMO_FAULT_HEADER, 'slow')
      .send({ amountClp: 1500 })
      .expect(201);

    expect(GatewayChargeResponseSchema.parse(response.body)).toEqual(
      response.body,
    );
    expect(store.count()).toBe(1);
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        correlationId,
        idempotencyKey,
        result: 'approved',
      }),
    );
  });

  it('aprueba sin cabecera de falla y admite un monto cero', async () => {
    const response = await charge().send({ amountClp: 0 }).expect(201);

    expect(GatewayChargeResponseSchema.parse(response.body)).toEqual(
      response.body,
    );
    expect(store.count()).toBe(1);
  });

  it('rechaza la falta de clave de idempotencia', async () => {
    await request(app.getHttpServer())
      .post('/charges')
      .send({ amountClp: 1500 })
      .expect(400);
    expect(store.count()).toBe(0);
  });

  it('rechaza una clave de idempotencia que no es UUID', async () => {
    idempotencyKey = 'invalid';
    await charge().send({ amountClp: 1500 }).expect(400);
    expect(store.count()).toBe(0);
  });

  it.each([{}, { amountClp: -1 }, { amountClp: 1.5 }, { amountClp: '1500' }])(
    'rechaza un cuerpo inválido %j',
    async (body) => {
      await charge().send(body).expect(400);
      expect(store.count()).toBe(0);
    },
  );

  it('rechaza una cabecera de falla inválida', async () => {
    await charge()
      .set(DEMO_FAULT_HEADER, 'invalid')
      .send({ amountClp: 1500 })
      .expect(400);
    expect(store.count()).toBe(0);
  });

  it('responde al healthcheck de vida', async () => {
    await request(app.getHttpServer())
      .get('/health/live')
      .expect(200, { status: 'ok', info: {}, error: {}, details: {} });
  });
});
