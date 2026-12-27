import { HeartbeatSchema, TraceSchema, type Heartbeat, type ServiceName, type Trace } from '@ticketera/contracts';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Channel } from 'amqplib';
import type { Logger } from 'pino';

export const DEMO_TRACES_EXCHANGE = 'demo.traces';
const MAX_DETAIL_LENGTH = 500;
const PUBLISH_TIMEOUT_MS = 5_000;
const TRACE_QUEUE_MAX_LENGTH = 1_000;

export type TraceInput = Omit<Trace, 'kind' | 'service' | 'occurredAt'>;
export type HeartbeatReading = Pick<Heartbeat, 'health' | 'breaker'>;

export interface DemoTelemetry {
  start(): void;
  trace(input: TraceInput): void;
  beat(): void;
  stop(): Promise<void>;
}

interface CreateDemoTelemetryOptions {
  connection: AmqpConnectionManager | null;
  service: ServiceName;
  instanceId: string;
  logger: Pick<Logger, 'warn' | 'debug'>;
  heartbeat: {
    intervalMs?: number;
    /** Con varias colas, el latido lleva la suma de sus mensajes. */
    queue?: string | string[];
    read(): Promise<HeartbeatReading>;
  };
}

export interface TraceConsumerOptions {
  connection: AmqpConnectionManager;
  logger: Pick<Logger, 'warn' | 'debug'>;
  onMessage(message: Trace | Heartbeat): void;
}

async function assertDemoTracesExchange(channel: Channel): Promise<void> {
  await channel.assertExchange(DEMO_TRACES_EXCHANGE, 'topic', { durable: false });
}

export function createDemoTelemetry(options: CreateDemoTelemetryOptions): DemoTelemetry {
  const { logger, heartbeat, service, instanceId } = options;
  const intervalMs = heartbeat.intervalMs ?? 5_000;
  let publisher: ChannelWrapper | undefined;
  let probe: ChannelWrapper | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let beating: Promise<void> | undefined;
  let pendingBeat = false;
  let stopped = false;
  let outageWarned = false;

  function isConnected(): boolean {
    return options.connection?.isConnected() ?? false;
  }

  // Un solo aviso por caída; se rearma cuando una publicación vuelve a salir.
  function warnOutage(context: object, message: string): void {
    if (outageWarned) return;
    outageWarned = true;
    logger.warn(context, message);
  }

  function warnDisconnected(routingKey: string): void {
    warnOutage({ routingKey }, 'Se descartó telemetría demo porque RabbitMQ no está conectado');
  }

  function getPublisher(): ChannelWrapper {
    if (!publisher) {
      publisher = options.connection!.createChannel({
        confirm: false,
        publishTimeout: PUBLISH_TIMEOUT_MS,
        setup: assertDemoTracesExchange,
      });
      publisher.on('error', (err) => warnOutage({ err }, 'Falló el canal de telemetría demo'));
    }
    return publisher;
  }

  function publish(routingKey: string, body: unknown): void {
    try {
      if (!isConnected()) {
        warnDisconnected(routingKey);
        return;
      }
      getPublisher()
        .publish(DEMO_TRACES_EXCHANGE, routingKey, Buffer.from(JSON.stringify(body)), {
          contentType: 'application/json',
          persistent: false,
        })
        .then(
          () => { outageWarned = false; },
          (err: unknown) => warnOutage({ err, routingKey }, 'Falló la publicación de telemetría demo'),
        );
    } catch (err) {
      warnOutage({ err, routingKey }, 'Falló la publicación de telemetría demo');
    }
  }

  function createProbeChannel(connection: AmqpConnectionManager): ChannelWrapper {
    const channel = connection.createChannel({
      confirm: false,
      // amqp-connection-manager no escucha 'error' en el canal crudo de
      // amqplib, solo 'close'. Si el broker cierra el canal por protocolo
      // (p. ej. 404 al consultar una cola inexistente), ese canal emite su
      // propio 'error' sin oyentes: Node lo escala a excepción no
      // controlada, lo que la conexión AMQP compartida interpreta como una
      // caída total y dispara un ciclo de reconexión que puede dejar sin
      // servicio al resto del proceso. Se registra aquí un oyente inocuo
      // sobre el canal crudo, antes de cualquier operación, para absorber
      // ese error sin que escale.
      setup: async (channel: Channel) => {
        channel.on('error', () => { /* se ignora: error de protocolo esperado en el canal sonda */ });
      },
    });
    channel.on('error', () => { /* se ignora: se recrea el canal sonda en el próximo latido */ });
    return channel;
  }

  async function probeQueueDepth(connection: AmqpConnectionManager, queue: string): Promise<number | null> {
    // Se reutiliza el mismo canal sonda entre latidos en vez de crear uno
    // nuevo en cada llamada: con latidos frecuentes eso generaba decenas de
    // canales por segundo, lo que desestabilizaba la conexión AMQP
    // compartida. Solo se recrea cuando el canal anterior quedó inutilizable
    // (p. ej. el broker lo cerró tras un error de protocolo, o nunca llegó a
    // conectar a tiempo).
    if (!probe) probe = createProbeChannel(connection);
    const current = probe;
    // Se evita depender de waitForConnect(): su espera basada en el evento
    // 'connect' puede quedar colgada para siempre si ese evento nunca llega
    // (p. ej. _onConnect falla en silencio). En su lugar se reintenta el
    // propio checkQueue ante el error síncrono "Not connected." que arroja
    // ChannelWrapper mientras el canal sonda aún no está listo.
    const deadline = Date.now() + 1_000;
    for (;;) {
      try {
        const result = await current.checkQueue(queue);
        return result.messageCount;
      } catch (err) {
        const notConnectedYet = err instanceof Error && err.message === 'Not connected.';
        if (notConnectedYet && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          continue;
        }
        if (probe === current) probe = undefined;
        current.close().catch(() => { /* tolera que ya esté cerrada o colgada */ });
        return null;
      }
    }
  }

  // En serie sobre el mismo canal sonda: un error de protocolo en una cola lo cierra.
  async function probeTotalDepth(
    connection: AmqpConnectionManager,
    queues: string[],
    expired: () => boolean,
  ): Promise<number | null> {
    let total = 0;
    for (const queue of queues) {
      // Fuera de plazo o detenido, no se sigue sondeando ni se abren canales.
      if (stopped || expired()) return null;
      const depth = await probeQueueDepth(connection, queue);
      if (depth === null) return null;
      total += depth;
    }
    return total;
  }

  async function readQueueDepth(): Promise<number | null> {
    const { connection } = options;
    const queues = [heartbeat.queue ?? []].flat();
    if (!queues.length || !connection || !connection.isConnected()) return null;
    return await new Promise<number | null>((resolve) => {
      let settled = false;
      const finish = (value: number | null): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), 1_500);
      probeTotalDepth(connection, queues, () => settled).then(
        (value) => { clearTimeout(timer); finish(value); },
        () => { clearTimeout(timer); finish(null); },
      );
    });
  }

  async function readHealth(): Promise<HeartbeatReading> {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        heartbeat.read(),
        new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(() => reject(new Error('La lectura de salud superó su plazo')), intervalMs);
        }),
      ]);
    } finally {
      clearTimeout(deadline);
    }
  }

  async function beatNow(): Promise<void> {
    const routingKey = `heartbeat.${service}`;
    if (!isConnected()) {
      warnDisconnected(routingKey);
      return;
    }
    let reading: HeartbeatReading;
    try {
      reading = await readHealth();
    } catch (err) {
      const message = 'Falló la lectura de salud para el latido de telemetría demo';
      if (isConnected()) logger.warn({ err }, message);
      else warnOutage({ err }, message);
      reading = { health: 'degraded', breaker: null };
    }
    if (stopped) return;
    const queueDepth = await readQueueDepth();
    if (stopped) return;
    const candidate: Heartbeat = {
      kind: 'heartbeat',
      service,
      instanceId,
      health: reading.health,
      breaker: reading.breaker,
      queueDepth,
      occurredAt: new Date().toISOString(),
    };
    const parsed = HeartbeatSchema.safeParse(candidate);
    if (!parsed.success) {
      logger.debug({ error: parsed.error }, 'Latido de telemetría demo inválido, se descartó');
      return;
    }
    publish(routingKey, parsed.data);
  }

  // Los latidos del intervalo se descartan si ya hay uno en curso.
  function triggerBeat(): void {
    if (stopped || beating) return;
    beating = beatNow()
      .catch((err: unknown) => logger.warn({ err }, 'Falló el latido de telemetría demo'))
      .finally(() => {
        beating = undefined;
        if (!pendingBeat) return;
        pendingBeat = false;
        triggerBeat();
      });
  }

  return {
    start() {
      if (stopped || timer) return;
      triggerBeat();
      timer = setInterval(triggerBeat, intervalMs);
    },

    trace(input) {
      if (stopped) return;
      try {
        const detail = input.detail.length > MAX_DETAIL_LENGTH
          ? input.detail.slice(0, MAX_DETAIL_LENGTH)
          : input.detail;
        const candidate: Trace = {
          ...input,
          detail,
          kind: 'trace',
          service,
          occurredAt: new Date().toISOString(),
        };
        const parsed = TraceSchema.safeParse(candidate);
        if (!parsed.success) {
          logger.debug({ error: parsed.error }, 'Traza de telemetría demo inválida, se descartó');
          return;
        }
        publish(`trace.${service}`, parsed.data);
      } catch (err) {
        logger.warn({ err }, 'Falló trace() de telemetría demo');
      }
    },

    // El latido en curso pudo leer un estado anterior: se deja uno pendiente.
    beat() {
      if (beating) pendingBeat = true;
      else triggerBeat();
    },

    async stop() {
      stopped = true;
      pendingBeat = false;
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      try {
        await beating;
      } catch {
        /* el error ya se registró en triggerBeat */
      }
      if (publisher) {
        const current = publisher;
        publisher = undefined;
        try {
          await current.close();
        } catch {
          /* tolera que ya esté cerrada */
        }
      }
      if (probe) {
        const current = probe;
        probe = undefined;
        try {
          await current.close();
        } catch {
          /* tolera que ya esté cerrada o colgada */
        }
      }
    },
  };
}

export function createTraceConsumer(options: TraceConsumerOptions): { close(): Promise<void> } {
  const { connection, logger, onMessage } = options;

  // Una excepción que llegue a amqplib cierra la conexión entera.
  function deliver(message: Trace | Heartbeat): void {
    try {
      onMessage(message);
    } catch (err) {
      logger.warn({ err }, 'Falló el manejador de un mensaje de telemetría demo');
    }
  }

  const channel = connection.createChannel({
    async setup(ch: Channel) {
      await ch.assertExchange(DEMO_TRACES_EXCHANGE, 'topic', { durable: false });
      const { queue } = await ch.assertQueue('', {
        exclusive: true,
        autoDelete: true,
        arguments: { 'x-max-length': TRACE_QUEUE_MAX_LENGTH },
      });
      await ch.bindQueue(queue, DEMO_TRACES_EXCHANGE, '#');
      await ch.consume(queue, (message) => {
        if (!message) return;
        let body: unknown;
        try {
          body = JSON.parse(message.content.toString('utf8'));
        } catch (err) {
          logger.debug({ err }, 'Mensaje de telemetría demo con cuerpo inválido, se descartó');
          return;
        }
        const trace = TraceSchema.safeParse(body);
        if (trace.success) {
          deliver(trace.data);
          return;
        }
        const heartbeatParsed = HeartbeatSchema.safeParse(body);
        if (heartbeatParsed.success) {
          deliver(heartbeatParsed.data);
          return;
        }
        logger.debug({ body }, 'Mensaje de telemetría demo no reconocido, se descartó');
      }, { noAck: true });
    },
  });
  channel.on('error', (err) => logger.warn({ err }, 'Falló el canal del consumidor de telemetría demo'));

  return {
    async close() {
      try {
        await channel.close();
      } catch {
        /* tolera que ya esté cerrada */
      }
    },
  };
}
