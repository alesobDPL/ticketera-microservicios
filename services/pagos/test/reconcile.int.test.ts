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
import { sql } from 'kysely';
import { createApp as createPasarelaApp } from '../../pasarela-simulada/src/main';
import { ChargesStore } from '../../pasarela-simulada/src/charges/charges.store';
import { ChargeExecutor } from '../src/charges/charge.executor';
import { ChargesRepository } from '../src/charges/charges.repository';
import { readConfig } from '../src/config';
import { PagosDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { PendingReconciler } from '../src/reconcile/pending.reconciler';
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
 * `failVoidAttempts` llamadas a `POST /charges/:key/void`, que responde
 * con 503 sin reenviarlas.
 */
function startVoidFailingProxy(targetUrl: string, failVoidAttempts: number) {
  const target = new URL(targetUrl);
  let voidCalls = 0;
  const server = createHttpServer((req, res) => {
    const isVoid = /\/charges\/[^/]+\/void$/.test(req.url ?? '');
    if (isVoid) voidCalls += 1;
    if (isVoid && voidCalls <= failVoidAttempts) {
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
  return { server, voidCallCount: () => voidCalls };
}

describe('Reconciliador de cobros y reembolsos colgados (PendingReconciler)', () => {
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
    pasarela = await createPasarelaApp({ PORT: 4012, LOG_LEVEL: 'silent' });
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
        // El temporizador queda apagado por defecto: cada prueba dispara
        // `runOnce()` a mano para no depender de tiempos reales de reloj.
        PENDING_RECONCILE_ENABLED: 'false',
        PENDING_RECONCILE_INTERVAL_MS: '1000000',
        PENDING_STALE_AFTER_MS: '50',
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

  function reconciler(): PendingReconciler {
    return app!.get(PendingReconciler);
  }

  function chargeCommand(reservationId: string) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENTS_CHARGE,
      correlationId: randomUUID(),
      payload: {
        reservationId,
        userId: randomUUID(),
        amount: 1500,
        demoFault: 'none',
      },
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

  async function queueIsEmpty(): Promise<boolean> {
    await delay(200);
    const stats = await publisher.checkQueue(resultQueue);
    return stats.messageCount === 0;
  }

  /** Registra un cobro en la pasarela real y crea su fila PENDING en `charges`. */
  async function createPendingCharge(
    reservationId: string,
    options: { ageMs?: number } = {},
  ): Promise<{ chargeId: string; correlationId: string }> {
    const chargeId = randomUUID();
    const correlationId = randomUUID();
    const response = await fetch(new URL('/charges', await pasarela!.getUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: chargeId,
      },
      body: JSON.stringify({ amountClp: 1500 }),
    });
    if (!response.ok) {
      throw new Error('No se pudo registrar el cobro en la pasarela de prueba');
    }
    await db
      .insertInto('charges')
      .values({
        id: chargeId,
        reservation_id: reservationId,
        user_id: randomUUID(),
        amount_clp: 1500,
        status: 'PENDING',
        correlation_id: correlationId,
      })
      .execute();

    const ageMs = options.ageMs ?? 500;
    if (ageMs > 0) {
      await db
        .updateTable('charges')
        .set({
          updated_at: sql<Date>`now() - (${ageMs}::bigint * interval '1 millisecond')`,
        })
        .where('id', '=', chargeId)
        .execute();
    }
    return { chargeId, correlationId };
  }

  /** Registra en la pasarela real un cobro aprobado y su fila APPROVED en `charges`. */
  async function createApprovedCharge(reservationId: string): Promise<string> {
    const chargeId = randomUUID();
    const response = await fetch(new URL('/charges', await pasarela!.getUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: chargeId,
      },
      body: JSON.stringify({ amountClp: 1500 }),
    });
    const body = (await response.json()) as { providerChargeId: string };
    await db
      .insertInto('charges')
      .values({
        id: chargeId,
        reservation_id: reservationId,
        user_id: randomUUID(),
        amount_clp: 1500,
        status: 'APPROVED',
        provider_charge_id: body.providerChargeId,
        correlation_id: randomUUID(),
      })
      .execute();
    return chargeId;
  }

  async function createStaleRefund(
    chargeId: string,
    ageMs = 500,
  ): Promise<{ refundId: string; correlationId: string }> {
    const refundId = randomUUID();
    const correlationId = randomUUID();
    await db
      .insertInto('refunds')
      .values({
        id: refundId,
        charge_id: chargeId,
        status: 'REQUESTED',
        correlation_id: correlationId,
      })
      .execute();
    await db
      .updateTable('refunds')
      .set({
        updated_at: sql<Date>`now() - (${ageMs}::bigint * interval '1 millisecond')`,
      })
      .where('id', '=', refundId)
      .execute();
    return { refundId, correlationId };
  }

  it(
    'anula un cobro PENDING colgado, publica payment.rejected (timeout) una sola vez, ' +
      'una vuelta posterior no repite nada y una reentrega del comando original ' +
      'repite el rechazo sin volver a llamar a la pasarela (CA1, CA4)',
    async () => {
      await startPasarela({});
      await start({});

      const reservationId = randomUUID();
      const { chargeId } = await createPendingCharge(reservationId);

      await reconciler().runOnce();
      const rejected = PaymentRejectedSchema.parse(await result());
      expect(rejected.payload.chargeId).toBe(chargeId);
      expect(rejected.payload.reason).toBe('timeout');

      const row = await db
        .selectFrom('charges')
        .selectAll()
        .where('id', '=', chargeId)
        .executeTakeFirstOrThrow();
      expect(row.status).toBe('REJECTED');
      expect(row.rejection_reason).toBe('timeout');
      expect(row.void_requested_at).not.toBeNull();
      expect(row.voided_at).not.toBeNull();
      expect(store.count()).toBe(0);

      // Una segunda vuelta no encuentra nada que reconciliar: no hay nuevo evento.
      await reconciler().runOnce();
      expect(await queueIsEmpty()).toBe(true);

      // La reentrega del `payments.charge` original encuentra el cobro ya
      // resuelto (vía `findOrCreate`/`finalResult`) y repite el rechazo sin
      // volver a llamar a la pasarela.
      await publish(chargeCommand(reservationId));
      const redelivered = PaymentRejectedSchema.parse(await result());
      expect(redelivered.payload.chargeId).toBe(chargeId);
      expect(redelivered.payload.reason).toBe('timeout');
      expect(store.count()).toBe(0);
    },
  );

  it('no toca un cobro PENDING reciente cuyo `begin` sigue en curso (CA2)', async () => {
    await startPasarela({});
    await start({});

    const reservationId = randomUUID();
    const { chargeId } = await createPendingCharge(reservationId, { ageMs: 0 });

    await reconciler().runOnce();

    const row = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('PENDING');
    expect(row.void_requested_at).toBeNull();
    expect(await queueIsEmpty()).toBe(true);
  });

  it(
    'dos reconciliadores corriendo a la vez sobre el mismo cobro colgado solo anulan ' +
      'una vez y publican un único evento (CA2)',
    async () => {
      await startPasarela({});
      await start({});

      const charges = app!.get(ChargesRepository);
      const refunds = app!.get(RefundsRepository);
      const executor = app!.get(ChargeExecutor);
      const refundHandler = app!.get(RefundHandler);
      const reconcilerA = reconciler();
      const reconcilerB = new PendingReconciler({
        charges,
        refunds,
        executor,
        refundHandler,
        db,
        logger: { info: jest.fn(), warn: jest.fn() },
        intervalMs: 1_000_000,
        staleAfterMs: 50,
      });

      const reservationId = randomUUID();
      const { chargeId } = await createPendingCharge(reservationId);

      await Promise.all([reconcilerA.runOnce(), reconcilerB.runOnce()]);

      await delay(200);
      const stats = await publisher.checkQueue(resultQueue);
      expect(stats.messageCount).toBe(1);
      const rejected = PaymentRejectedSchema.parse(await result());
      expect(rejected.payload.chargeId).toBe(chargeId);

      const row = await db
        .selectFrom('charges')
        .selectAll()
        .where('id', '=', chargeId)
        .executeTakeFirstOrThrow();
      expect(row.status).toBe('REJECTED');
      expect(row.voided_at).not.toBeNull();
    },
  );

  it(
    'si la anulación falla deja el cobro PENDING marcado; cuando vuelve a quedar ' +
      'colgado, una vuelta posterior lo termina (CA3)',
    async () => {
      await startPasarela({});
      const pasarelaUrl = await pasarela!.getUrl();
      const { server, voidCallCount } = startVoidFailingProxy(pasarelaUrl, 4);
      proxy = server;
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Proxy sin puerto asignado');
      const proxyUrl = `http://127.0.0.1:${address.port}`;

      await start({ PASARELA_URL: proxyUrl });

      const reservationId = randomUUID();
      const { chargeId } = await createPendingCharge(reservationId);

      await reconciler().runOnce();
      expect(await queueIsEmpty()).toBe(true);

      const stuck = await db
        .selectFrom('charges')
        .selectAll()
        .where('id', '=', chargeId)
        .executeTakeFirstOrThrow();
      expect(stuck.status).toBe('PENDING');
      expect(stuck.void_requested_at).not.toBeNull();
      expect(stuck.voided_at).toBeNull();

      // Simula que, tras la vuelta fallida, el cobro vuelve a quedar colgado
      // (pasa el tiempo); la pasarela ya no falla más allá de los 4 intentos
      // configurados en el proxy, así que esta vuelta sí logra anularlo.
      await db
        .updateTable('charges')
        .set({ updated_at: sql<Date>`now() - interval '1 second'` })
        .where('id', '=', chargeId)
        .execute();

      await reconciler().runOnce();
      const rejected = PaymentRejectedSchema.parse(await result());
      expect(rejected.payload.chargeId).toBe(chargeId);
      expect(rejected.payload.reason).toBe('timeout');
      expect(voidCallCount()).toBe(5);

      const finished = await db
        .selectFrom('charges')
        .selectAll()
        .where('id', '=', chargeId)
        .executeTakeFirstOrThrow();
      expect(finished.status).toBe('REJECTED');
      expect(finished.voided_at).not.toBeNull();
    },
  );

  it(
    'con PENDING_RECONCILE_ENABLED=false no dispara el temporizador, pero runOnce ' +
      'sigue siendo invocable directamente (CA6)',
    async () => {
      await startPasarela({});
      await start({
        PENDING_RECONCILE_ENABLED: 'false',
        PENDING_RECONCILE_INTERVAL_MS: '50',
        PENDING_STALE_AFTER_MS: '10',
      });

      const reservationId = randomUUID();
      const { chargeId } = await createPendingCharge(reservationId, { ageMs: 50 });

      // Si el temporizador estuviera activo habría tenido tiempo de sobra
      // (varias vueltas de 50 ms) para resolver el cobro por su cuenta.
      await delay(300);
      const untouched = await db
        .selectFrom('charges')
        .selectAll()
        .where('id', '=', chargeId)
        .executeTakeFirstOrThrow();
      expect(untouched.status).toBe('PENDING');
      expect(untouched.void_requested_at).toBeNull();
      expect(await queueIsEmpty()).toBe(true);

      await reconciler().runOnce();
      const rejected = PaymentRejectedSchema.parse(await result());
      expect(rejected.payload.chargeId).toBe(chargeId);
    },
  );

  it(
    'resume un reembolso REQUESTED colgado hasta dejarlo DONE y publica ' +
      'payment.refunded una sola vez (CA5)',
    async () => {
      await startPasarela({});
      await start({});

      const reservationId = randomUUID();
      const chargeId = await createApprovedCharge(reservationId);
      const { refundId } = await createStaleRefund(chargeId);

      await reconciler().runOnce();
      const event = PaymentRefundedSchema.parse(await result());
      expect(event.payload.reservationId).toBe(reservationId);
      expect(event.payload.refundId).toBe(refundId);

      const row = await db
        .selectFrom('refunds')
        .selectAll()
        .where('id', '=', refundId)
        .executeTakeFirstOrThrow();
      expect(row.status).toBe('DONE');
      expect(row.provider_refund_id).not.toBeNull();
      expect(store.refundCount()).toBe(1);

      // Una segunda vuelta no encuentra nada que reconciliar: no hay nuevo evento.
      await reconciler().runOnce();
      expect(await queueIsEmpty()).toBe(true);
    },
  );
});
