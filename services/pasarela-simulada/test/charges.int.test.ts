import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CORRELATION_HEADER,
  DEMO_FAULT_HEADER,
  GatewayChargeResponseSchema,
  GatewayRefundResponseSchema,
  GatewayVoidResponseSchema,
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
    const slowEnvironment = {
      SLOW_ATTEMPT_DELAY_MS: '300',
      SLOW_APPROVE_DELAY_MS: '100',
      SLOW_FAILING_ATTEMPTS: '2',
    };
    jest.replaceProperty(process, 'env', {
      ...process.env,
      ...slowEnvironment,
    });
    const module = await Test.createTestingModule({
      imports: [
        AppModule.register(readConfig(slowEnvironment), {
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
    jest.restoreAllMocks();
  });

  function charge() {
    return request(app.getHttpServer())
      .post('/charges')
      .set(IDEMPOTENCY_KEY_HEADER, idempotencyKey)
      .set(CORRELATION_HEADER, correlationId);
  }

  function voidCharge() {
    return request(app.getHttpServer()).post(`/charges/${idempotencyKey}/void`);
  }

  function refundCharge() {
    return request(app.getHttpServer()).post(
      `/charges/${idempotencyKey}/refund`,
    );
  }

  function slowCharge() {
    return charge().set(DEMO_FAULT_HEADER, 'slow').send({ amountClp: 1500 });
  }

  it('consulta una sola vez la clave por solicitud de cobro', async () => {
    const calls = jest.spyOn(store, 'get');

    const first = await charge().send({ amountClp: 1500 }).expect(201);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(calls).toHaveBeenCalledWith(idempotencyKey);

    await charge().send({ amountClp: 1500 }).expect(201, first.body);
    expect(calls).toHaveBeenCalledTimes(2);
  });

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
    expect(store.requestCount()).toBe(2);
    expect(store.attempts(idempotencyKey)).toBe(2);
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

  it('aprueba un intento lento sin corte tras la espera larga y registra una advertencia', async () => {
    const start = performance.now();
    const response = await slowCharge().expect(201);

    expect(performance.now() - start).toBeGreaterThanOrEqual(300);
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

    await slowCharge().timeout({ response: 75 }).expect(201, response.body);
    await charge()
      .set(DEMO_FAULT_HEADER, 'fail')
      .send({ amountClp: 1500 })
      .expect(201, response.body);
    expect(store.count()).toBe(1);
  });

  it('descarta los dos primeros intentos lentos si el cliente corta y aprueba el tercero', async () => {
    for (const attempt of [1, 2]) {
      await expect(
        slowCharge().timeout({ response: 150 }),
      ).rejects.toMatchObject({
        timeout: 150,
      });
      await delay(300);
      expect(store.count()).toBe(0);
      expect(store.attempts(idempotencyKey)).toBe(attempt);
      expect(
        logs.filter((log) => log.msg === 'Cobro descartado: el cliente cortó'),
      ).toHaveLength(attempt);
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          correlationId,
          idempotencyKey,
          msg: 'Cobro descartado: el cliente cortó',
        }),
      );
    }

    const start = performance.now();
    const approved = await slowCharge().timeout({ response: 250 }).expect(201);
    expect(performance.now() - start).toBeGreaterThanOrEqual(100);
    expect(GatewayChargeResponseSchema.parse(approved.body)).toEqual(
      approved.body,
    );
    expect(store.count()).toBe(1);
    expect(store.requestCount()).toBe(3);
    expect(store.attempts(idempotencyKey)).toBe(3);
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'info',
        correlationId,
        idempotencyKey,
        result: 'approved',
      }),
    );
  });

  it('descarta también un intento lento con espera corta si el cliente corta', async () => {
    for (const attempt of [1, 2]) {
      await charge()
        .set(DEMO_FAULT_HEADER, 'fail')
        .send({ amountClp: 1500 })
        .expect(503);
      expect(store.attempts(idempotencyKey)).toBe(attempt);
    }
    await expect(slowCharge().timeout({ response: 50 })).rejects.toMatchObject({
      timeout: 50,
    });
    await delay(150);
    expect(store.count()).toBe(0);
    expect(store.requestCount()).toBe(3);
    expect(store.attempts(idempotencyKey)).toBe(3);
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        idempotencyKey,
        msg: 'Cobro descartado: el cliente cortó',
      }),
    );
  });

  it('conserva una sola respuesta para dos intentos lentos simultáneos', async () => {
    const [first, second] = await Promise.all([
      slowCharge().expect(201),
      slowCharge().expect(201),
    ]);
    expect(first.body).toEqual(second.body);
    expect(store.count()).toBe(1);
    expect(store.attempts(idempotencyKey)).toBe(2);
  });

  it.each(['approved', 'unknown', 'failed'])(
    'anula una clave %s y deja una lápida idempotente',
    async (state) => {
      if (state === 'approved') {
        await charge().send({ amountClp: 1500 }).expect(201);
      } else if (state === 'failed') {
        await charge()
          .set(DEMO_FAULT_HEADER, 'fail')
          .send({ amountClp: 1500 })
          .expect(503);
      }

      const response = await voidCharge()
        .set(DEMO_FAULT_HEADER, 'fail')
        .expect(200);
      expect(GatewayVoidResponseSchema.parse(response.body)).toEqual(
        response.body,
      );
      await voidCharge()
        .set(DEMO_FAULT_HEADER, 'slow')
        .expect(200, response.body);
      await voidCharge()
        .set(DEMO_FAULT_HEADER, 'invalid')
        .expect(200, response.body);
      expect(store.count()).toBe(0);
      expect(store.refundCount()).toBe(0);

      for (const fault of ['none', 'fail', 'slow', 'invalid']) {
        await charge()
          .set(DEMO_FAULT_HEADER, fault)
          .send({ amountClp: 1500 })
          .expect(409);
      }
      expect(store.requestCount()).toBe(state === 'unknown' ? 4 : 5);
      expect(store.count()).toBe(0);
    },
  );

  it('mantiene la lápida si se anula durante una espera lenta', async () => {
    await Promise.all([
      slowCharge().expect(409),
      (async () => {
        await delay(50);
        expect(store.attempts(idempotencyKey)).toBe(1);
        await voidCharge().expect(200);
      })(),
    ]);
    expect(store.count()).toBe(0);
    await charge().send({ amountClp: 1500 }).expect(409);
  });

  it('reembolsa una clave aprobada conservando el identificador y deja una lápida', async () => {
    await charge().send({ amountClp: 1500 }).expect(201);
    const response = await refundCharge()
      .set(DEMO_FAULT_HEADER, 'fail')
      .expect(200);
    expect(GatewayRefundResponseSchema.parse(response.body)).toEqual(
      response.body,
    );
    await refundCharge()
      .set(DEMO_FAULT_HEADER, 'slow')
      .expect(200, response.body);
    await refundCharge()
      .set(DEMO_FAULT_HEADER, 'invalid')
      .expect(200, response.body);
    expect(store.count()).toBe(1);
    expect(store.refundCount()).toBe(1);

    for (const fault of ['none', 'fail', 'slow', 'invalid']) {
      await charge()
        .set(DEMO_FAULT_HEADER, fault)
        .send({ amountClp: 1500 })
        .expect(409);
    }
    expect(store.requestCount()).toBe(5);
    expect(store.count()).toBe(1);
    expect(store.refundCount()).toBe(1);
    await voidCharge().expect(409);
    await refundCharge().expect(200, response.body);
    expect(store.count()).toBe(1);
    expect(store.refundCount()).toBe(1);
  });

  it('rechaza un reembolso de clave desconocida o anulada', async () => {
    await refundCharge().expect(404);
    await voidCharge().expect(200);
    await refundCharge().expect(409);
    expect(store.count()).toBe(0);
    expect(store.refundCount()).toBe(0);
    expect(store.requestCount()).toBe(0);
  });

  it('rechaza una clave no UUID al anular y reembolsar', async () => {
    idempotencyKey = 'invalid';
    await voidCharge().expect(400);
    await refundCharge().expect(400);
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
    expect(store.requestCount()).toBe(1);
    expect(store.attempts(idempotencyKey)).toBe(0);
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
