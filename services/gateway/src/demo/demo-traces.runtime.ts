import type { ServerResponse } from 'node:http';
import { finished } from 'node:stream/promises';
import {
  Inject,
  Injectable,
  type MessageEvent,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { DemoFaultState, DemoStreamEvent } from '@ticketera/contracts';
import {
  createAmqpConnection,
  createTraceConsumer,
} from '@ticketera/messaging';
import { PinoLogger } from 'nestjs-pino';
import { Observable } from 'rxjs';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';
import { PostgresIndicator } from '../health/postgres.indicator';
import { RedisIndicator } from '../health/redis.indicator';
import { DemoFaultReader } from './demo-fault.reader';
import { DemoHub, type DemoSubscription } from './demo-hub';

const STATE_INTERVAL_MS = 2_000;
const SELF_HEALTH_INTERVAL_MS = 5_000;
const STREAMS_CLOSE_TIMEOUT_MS = 1_000;
const AMQP_CONNECT_TIMEOUT_MS = 2_000;
const STREAM_AGE_JITTER = 0.1;

interface OpenStream {
  response: ServerResponse;
  complete(): void;
}

// Dueño de la conexión AMQP y de los streams abiertos de la consola demo.
@Injectable()
export class DemoTracesRuntime implements OnModuleInit, OnModuleDestroy {
  private readonly hub: DemoHub;
  private readonly streams = new Set<OpenStream>();
  private connection?: ReturnType<typeof createAmqpConnection>;
  private consumer?: ReturnType<typeof createTraceConsumer>;
  private closing = false;
  private readingSelf = false;
  private selfReadAt = 0;

  constructor(
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
    private readonly demoFault: DemoFaultReader,
    private readonly postgres: PostgresIndicator,
    private readonly redis: RedisIndicator,
    private readonly logger: PinoLogger,
  ) {
    this.hub = new DemoHub({
      maxStreams: config.DEMO_STREAMS_MAX,
      maxStreamsPerIp: config.DEMO_STREAMS_PER_IP,
    });
  }

  onModuleInit(): void {
    if (!this.config.RABBITMQ_URL) return;
    // El cuerpo de un mensaje descartado puede llevar datos de un comprador.
    const logger = this.logger.logger.child({}, { redact: ['body'] });
    const connection = createAmqpConnection({
      url: this.config.RABBITMQ_URL,
      logger,
    });
    // Sin plazo, un broker que no responde dejaría el cierre colgado.
    connection.connectionOptions = { timeout: AMQP_CONNECT_TIMEOUT_MS };
    connection.on('connect', () => this.hub.setBroker(true));
    connection.on('disconnect', () => this.hub.setBroker(false));
    // Si hay un intento en curso, `close()` aguarda hasta el reintento: al cerrar,
    // la espera se anula.
    const stopRetrying = () => {
      if (this.closing) connection.reconnectTimeInSeconds = 0;
    };
    connection.on('connectFailed', stopRetrying);
    connection.on('disconnect', stopRetrying);
    this.connection = connection;
    this.consumer = createTraceConsumer({
      connection,
      logger,
      onMessage: (message) => this.hub.accept(message),
    });
  }

  notifyFault(userId: string, fault: DemoFaultState): void {
    this.hub.notifyFault(userId, fault);
  }

  // El cupo se toma al suscribirse y se libera en la limpieza del Observable.
  stream(
    { userId, ip }: DemoSubscription,
    response: ServerResponse,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      const send = (event: DemoStreamEvent) => subscriber.next({ data: event });
      const sendState = () => {
        send({ type: 'state', state: this.hub.state() });
        void this.readSelfHealth();
      };
      // Nada sale antes de tener el cupo: así el rechazo conserva su código HTTP.
      const recent: DemoStreamEvent[] = [];
      let ready = false;
      let faultSent = false;
      const unsubscribe = this.hub.subscribe({ userId, ip }, (event) => {
        if (event.type === 'fault') faultSent = true;
        if (ready) send(event);
        else recent.push(event);
      });
      const stream = { response, complete: () => subscriber.complete() };
      this.streams.add(stream);
      ready = true;
      sendState();
      recent.forEach(send);
      const timer = setInterval(sendState, STATE_INTERVAL_MS);
      const expiry = setTimeout(
        () => this.expire(stream),
        // El azar evita que los streams abiertos a la vez reconecten juntos.
        this.config.DEMO_STREAM_MAX_AGE_SECONDS *
          1_000 *
          (1 - Math.random() * STREAM_AGE_JITTER),
      );
      void this.demoFault.state(userId).then((fault) => {
        // Una falla avisada mientras se leía es más nueva que esta lectura.
        if (!faultSent && !subscriber.closed) send({ type: 'fault', fault });
      });

      return () => {
        clearInterval(timer);
        clearTimeout(expiry);
        unsubscribe();
        this.streams.delete(stream);
      };
    });
  }

  // La reconexión vuelve a pasar por la sesión y por los topes.
  private expire({ response, complete }: OpenStream): void {
    complete();
    // Un cliente que no lee no puede conservar la conexión.
    const force = setTimeout(
      () => response.destroy(),
      STREAMS_CLOSE_TIMEOUT_MS,
    );
    force.unref();
    void finished(response)
      .catch(() => undefined)
      .then(() => clearTimeout(force));
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    await this.closeStreams();
    try {
      await this.consumer?.close();
      await this.connection?.close();
    } catch {
      this.logger.warn('No se pudo cerrar la conexión AMQP de la consola demo');
    }
  }

  // Nest cierra el servidor HTTP después: una respuesta abierta lo retendría.
  private async closeStreams(): Promise<void> {
    this.hub.close();
    const open = [...this.streams];
    if (open.length === 0) return;
    const ended = Promise.all(
      open.map(({ response }) => finished(response).catch(() => undefined)),
    );
    for (const stream of open) stream.complete();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      ended.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(resolve, STREAMS_CLOSE_TIMEOUT_MS, true);
      }),
    ]);
    clearTimeout(timer);
    // Un cliente que no lee no puede retener el cierre.
    if (timedOut) for (const { response } of open) response.destroy();
  }

  // Solo se llama desde un stream abierto: sin consola no hay lecturas.
  private async readSelfHealth(): Promise<void> {
    const now = Date.now();
    if (this.readingSelf || now - this.selfReadAt < SELF_HEALTH_INTERVAL_MS)
      return;
    this.readingSelf = true;
    this.selfReadAt = now;
    try {
      const [postgres, redis] = await Promise.all([
        this.postgres.check(),
        this.redis.check(),
      ]);
      const up =
        postgres.postgres.status === 'up' && redis.redis.status === 'up';
      this.hub.setSelf(up ? 'up' : 'degraded');
    } catch {
      this.hub.setSelf('degraded');
    } finally {
      this.readingSelf = false;
    }
  }
}
