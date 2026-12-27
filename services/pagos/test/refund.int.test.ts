import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  createServer as createHttpServer,
  request as httpRequest,
  type Server,
} from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import {
  IDEMPOTENCY_KEY_HEADER,
  MESSAGE_TYPES,
  PaymentRefundedSchema,
  PaymentRejectedSchema,
  type F3Message,
} from '@ticketera/contracts';
import { assertTopology, buildEnvelope } from '@ticketera/messaging';
import { createApp as createPasarelaApp } from '../../pasarela-simulada/src/main';
import { ChargesStore } from '../../pasarela-simulada/src/charges/charges.store';
import { CIRCUIT_BREAKERS } from '../src/app.module';
import { ChargesRepository } from '../src/charges/charges.repository';
import type { CircuitLanes } from '../src/charges/circuit-lanes';
import { PasarelaClient } from '../src/charges/pasarela.client';
import { readConfig } from '../src/config';
import { PagosDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { RefundHandler } from '../src/refunds/refund.handler';
import { RefundsRepository } from '../src/refunds/refunds.repository';

jest.setTimeout(120_000);

async function freePort(): Promise<number> {
  const server = createTcpServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Puerto de prueba no disponible');
    return address.port;
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  }
}

async function eventually<T>(
  read: () => Promise<T>,
  description: string,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + 15_000;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

/**
 * Proxy HTTP que reenvía todo a la pasarela real, salvo las primeras
 * `failAttempts` llamadas que calcen con `pathPattern`, que responde con 503
 * sin reenviarlas.
 */
function startFailingProxy(
  targetUrl: string,
  pathPattern: RegExp,
  failAttempts: number,
) {
  const target = new URL(targetUrl);
  let matchedCalls = 0;
  const server = createHttpServer((req, res) => {
    const matches = pathPattern.test(req.url ?? '');
    if (matches) matchedCalls += 1;
    if (matches && matchedCalls <= failAttempts) {
      req.resume();
      res.writeHead(503);
      res.end();
      return;
    }
    const proxyReq = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    const onClientGone = () => proxyReq.destroy();
    req.once('aborted', onClientGone);
    res.once('close', onClientGone);
    req.pipe(proxyReq);
    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502);
      }
      res.end();
    });
  });
  return { server, matchedCallCount: () => matchedCalls };
}

describe('Reembolso de pagos (payments.refund)', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let app: NestExpressApplication | undefined;
  let pasarela: NestExpressApplication | undefined;
  let proxy: Server | undefined;
  let db: PagosDatabase;
  let store: ChargesStore;
  let resultQueue: string;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
      .start();
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withWaitStrategy(
        Wait.forHttp(
          '/api/health/checks/ready-to-serve-clients',
          15672,
        ).withBasicCredentials('guest', 'guest'),
      )
      .withStartupTimeout(90_000)
      .withExposedPorts(15672, { container: 5672, host: await freePort() })
      .start();
    broker = await connect(
      `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
    );
    publisher = await broker.createConfirmChannel();
    await assertTopology(publisher, {
      service: 'pagos',
      queue: 'commands',
      bindings: [MESSAGE_TYPES.PAYMENTS_CHARGE, MESSAGE_TYPES.PAYMENTS_REFUND],
      prefetch: 1,
    });
  }, 240_000);

  beforeEach(async () => {
    await publisher.purgeQueue('pagos.commands');
    await publisher.purgeQueue('pagos.dlq');
    resultQueue = (await publisher.assertQueue('', { exclusive: true })).queue;
    await publisher.bindQueue(resultQueue, 'ticketera', 'payment.*');
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await pasarela?.close();
    pasarela = undefined;
    if (proxy) {
      await new Promise<void>((resolve) => proxy!.close(() => resolve()));
      proxy = undefined;
    }
    if (resultQueue) await publisher.deleteQueue(resultQueue);
    resultQueue = '';
  });

  afterAll(async () => {
    await broker?.close();
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  async function startPasarela(envOverrides: Record<string, string> = {}) {
    jest.replaceProperty(process, 'env', { ...process.env, ...envOverrides });
    pasarela = await createPasarelaApp({ PORT: 4011, LOG_LEVEL: 'silent' });
    await pasarela.listen(0, '127.0.0.1');
    store = pasarela.get(ChargesStore);
  }

  async function start(overrides: Record<string, string> = {}) {
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
        PASARELA_URL: await pasarela!.getUrl(),
        PASARELA_TIMEOUT_MS: '200',
        OUTBOX_RELAY_INTERVAL_MS: '25',
        CHARGE_RETRY_BASE_DELAY_MS: '10',
        CIRCUIT_FAILURE_THRESHOLD: '4',
        CIRCUIT_WINDOW_MS: '60000',
        CIRCUIT_OPEN_MS: '15000',
        LOG_LEVEL: 'silent',
        ...overrides,
      }),
    );
    db = app.get(PagosDatabase);
    await db.deleteFrom('processed_messages').execute();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('refunds').execute();
    await db.deleteFrom('charges').execute();
    await app.init();
    await eventually(
      async () => (await publisher.checkQueue('pagos.commands')).consumerCount,
      'el consumidor',
    );
  }

  function refundCommand(reservationId: string) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENTS_REFUND,
      correlationId: randomUUID(),
      payload: { reservationId },
    });
  }

  function chargeCommand(
    demoFault: 'none' | 'fail' | 'slow' = 'none',
    reservationId = randomUUID(),
  ) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENTS_CHARGE,
      correlationId: randomUUID(),
      payload: { reservationId, userId: randomUUID(), amount: 1500, demoFault },
    });
  }

  async function publish(envelope: F3Message) {
    publisher.publish(
      'ticketera',
      envelope.type,
      Buffer.from(JSON.stringify(envelope)),
      { persistent: true },
    );
    await publisher.waitForConfirms();
  }

  async function result() {
    const message = await eventually(
      () => publisher.get(resultQueue, { noAck: true }),
      'el resultado publicado',
    );
    if (!message) throw new Error('Resultado ausente');
    return JSON.parse(message.content.toString()) as unknown;
  }

  /** Crea en la pasarela real un cobro aprobado y su fila APPROVED en `charges`. */
  async function createApprovedCharge(
    reservationId: string,
    options: { registerInPasarela?: boolean } = {},
  ): Promise<string> {
    const chargeId = randomUUID();
    const correlationId = randomUUID();
    let providerChargeId: string | null = null;
    if (options.registerInPasarela !== false) {
      const response = await fetch(new URL('/charges', await pasarela!.getUrl()), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [IDEMPOTENCY_KEY_HEADER]: chargeId,
        },
        body: JSON.stringify({ amountClp: 1500 }),
      });
      const body = (await response.json()) as { providerChargeId: string };
      providerChargeId = body.providerChargeId;
    }
    await db
      .insertInto('charges')
      .values({
        id: chargeId,
        reservation_id: reservationId,
        user_id: randomUUID(),
        amount_clp: 1500,
        status: 'APPROVED',
        provider_charge_id: providerChargeId,
        correlation_id: correlationId,
      })
      .execute();
    return chargeId;
  }

  it('reembolsa un cobro aprobado y publica payment.refunded una sola vez (CA1)', async () => {
    await startPasarela({});
    await start({});

    const reservationId = randomUUID();
    const chargeId = await createApprovedCharge(reservationId);

    await publish(refundCommand(reservationId));
    const event = PaymentRefundedSchema.parse(await result());

    expect(event.payload.reservationId).toBe(reservationId);
    expect(store.refundCount()).toBe(1);

    const row = await db
      .selectFrom('refunds')
      .selectAll()
      .where('charge_id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('DONE');
    expect(row.id).toBe(event.payload.refundId);
    expect(row.provider_refund_id).not.toBeNull();
  });

  it('un segundo mensaje con otro messageId repite el mismo refundId sin reembolsar dos veces (CA2, CA8)', async () => {
    await startPasarela({});
    await start({});

    const reservationId = randomUUID();
    const chargeId = await createApprovedCharge(reservationId);

    await publish(refundCommand(reservationId));
    const first = PaymentRefundedSchema.parse(await result());

    // Mismo `reservationId`, otro `messageId` (cada `buildEnvelope` genera uno nuevo).
    await publish(refundCommand(reservationId));
    const second = PaymentRefundedSchema.parse(await result());

    expect(second.payload.refundId).toBe(first.payload.refundId);
    expect(store.refundCount()).toBe(1);

    const rows = await db
      .selectFrom('refunds')
      .selectAll()
      .where('charge_id', '=', chargeId)
      .execute();
    expect(rows).toHaveLength(1);
  });

  it('se completa aunque el circuito de cobros esté abierto por otro cobro con demoFault=fail (CA3)', async () => {
    await startPasarela({});
    await start({ CIRCUIT_FAILURE_THRESHOLD: '4', CHARGE_RETRY_BASE_DELAY_MS: '10' });
    const breaker = app!.get<CircuitLanes>(CIRCUIT_BREAKERS).demo;

    // Agota los intentos de un cobro con falla simulada: abre el circuito.
    await publish(chargeCommand('fail'));
    const rejected = PaymentRejectedSchema.parse(await result());
    expect(rejected.payload.reason).toBe('gateway_error');
    expect(breaker.state()).toBe('open');

    const reservationId = randomUUID();
    const chargeId = await createApprovedCharge(reservationId);

    const acquireSpy = jest.spyOn(breaker, 'tryAcquire');
    await publish(refundCommand(reservationId));
    const event = PaymentRefundedSchema.parse(await result());

    expect(event.payload.reservationId).toBe(reservationId);
    expect(acquireSpy).not.toHaveBeenCalled();

    const row = await db
      .selectFrom('refunds')
      .selectAll()
      .where('charge_id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('DONE');
    expect(store.refundCount()).toBe(1);
  });

  it('la pasarela respondiendo 503 dos veces y 200 a la tercera deja el reembolso en DONE tras 3 intentos (CA4)', async () => {
    await startPasarela({});
    const pasarelaUrl = await pasarela!.getUrl();
    const { server, matchedCallCount } = startFailingProxy(
      pasarelaUrl,
      /\/charges\/[^/]+\/refund$/,
      2,
    );
    proxy = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Proxy sin puerto asignado');
    const proxyUrl = `http://127.0.0.1:${address.port}`;

    await start({ PASARELA_URL: proxyUrl, CHARGE_RETRY_BASE_DELAY_MS: '10' });

    const reservationId = randomUUID();
    const chargeId = await createApprovedCharge(reservationId);

    await publish(refundCommand(reservationId));
    const event = PaymentRefundedSchema.parse(await result());

    expect(event.payload.reservationId).toBe(reservationId);
    expect(matchedCallCount()).toBe(3);

    const row = await db
      .selectFrom('refunds')
      .selectAll()
      .where('charge_id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'DONE', attempts: 2 });
    expect(store.refundCount()).toBe(1);
  });

  it('un cobro PENDING reencola el mensaje sin crear fila en refunds (CA6)', async () => {
    await startPasarela({});
    await start({});

    const reservationId = randomUUID();
    const chargeId = randomUUID();
    await db
      .insertInto('charges')
      .values({
        id: chargeId,
        reservation_id: reservationId,
        user_id: randomUUID(),
        amount_clp: 1500,
        status: 'PENDING',
        correlation_id: randomUUID(),
      })
      .execute();

    await publish(refundCommand(reservationId));
    await delay(400);

    const rows = await db
      .selectFrom('refunds')
      .selectAll()
      .where('charge_id', '=', chargeId)
      .execute();
    expect(rows).toHaveLength(0);
  });

  it('un cobro REJECTED o inexistente no crea fila ni evento; solo registra un warn (CA7)', async () => {
    await startPasarela({});
    await start({});
    const charges = app!.get(ChargesRepository);
    const refunds = app!.get(RefundsRepository);
    const pasarelaClient = app!.get(PasarelaClient);

    const rejectedReservationId = randomUUID();
    const rejectedChargeId = randomUUID();
    await db
      .insertInto('charges')
      .values({
        id: rejectedChargeId,
        reservation_id: rejectedReservationId,
        user_id: randomUUID(),
        amount_clp: 1500,
        status: 'REJECTED',
        rejection_reason: 'gateway_error',
        correlation_id: randomUUID(),
      })
      .execute();

    const warnRejected = jest.fn();
    const handlerForRejected = new RefundHandler(
      charges,
      refunds,
      pasarelaClient,
      { info: jest.fn(), warn: warnRejected },
      10,
    );
    const outcomeRejected = await handlerForRejected.begin(
      refundCommand(rejectedReservationId),
    );
    expect(outcomeRejected).toEqual({
      done: { kind: 'skipped', reason: 'charge_rejected' },
    });
    expect(warnRejected).toHaveBeenCalledTimes(1);

    const missingReservationId = randomUUID();
    const warnMissing = jest.fn();
    const handlerForMissing = new RefundHandler(
      charges,
      refunds,
      pasarelaClient,
      { info: jest.fn(), warn: warnMissing },
      10,
    );
    const outcomeMissing = await handlerForMissing.begin(
      refundCommand(missingReservationId),
    );
    expect(outcomeMissing).toEqual({
      done: { kind: 'skipped', reason: 'charge_not_found' },
    });
    expect(warnMissing).toHaveBeenCalledTimes(1);

    const rows = await db.selectFrom('refunds').selectAll().execute();
    expect(rows).toHaveLength(0);
  });

  it('la pasarela reiniciada (404, sin memoria del cobro) deja el reembolso DONE con provider_refund_id nulo (CA5)', async () => {
    await startPasarela({});
    await start({});
    const charges = app!.get(ChargesRepository);
    const refunds = app!.get(RefundsRepository);
    const pasarelaClient = app!.get(PasarelaClient);

    const reservationId = randomUUID();
    const chargeId = await createApprovedCharge(reservationId, {
      registerInPasarela: false,
    });

    const warn = jest.fn();
    const handler = new RefundHandler(
      charges,
      refunds,
      pasarelaClient,
      { info: jest.fn(), warn },
      10,
    );
    const outcome = await handler.begin(refundCommand(reservationId));
    expect(outcome).toMatchObject({
      done: { kind: 'done', providerRefundId: null },
    });
    expect(warn).toHaveBeenCalledTimes(1);

    if ('done' in outcome && outcome.done.kind === 'done') {
      await db
        .transaction()
        .execute((trx) =>
          handler.finish(trx, refundCommand(reservationId), outcome.done as never),
        );
    }

    const row = await db
      .selectFrom('refunds')
      .selectAll()
      .where('charge_id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('DONE');
    expect(row.provider_refund_id).toBeNull();
  });
});
