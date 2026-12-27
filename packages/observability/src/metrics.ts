import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServiceName } from '@ticketera/contracts';
import type { Logger } from 'pino';
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from 'prom-client';

export const SERVICE_METRICS: unique symbol = Symbol('SERVICE_METRICS');

export type GaugeSample = { labels?: Record<string, string>; value: number };

/** Compatible con `MessageOutcome` de packages/messaging, sin importarlo. */
export type MessageObservation = {
  queue: string;
  type: string;
  outcome: string;
};

export interface ServiceMetrics {
  httpMiddleware(
    request: IncomingMessage,
    response: ServerResponse,
    next: () => void,
  ): void;
  onMessage(observation: MessageObservation): void;
  gauge(options: {
    name: string;
    help: string;
    labelNames?: string[];
    read(): GaugeSample[] | Promise<GaugeSample[]>;
  }): void;
  render(): Promise<{ contentType: string; body: string }>;
}

type GaugeOptions = Parameters<ServiceMetrics['gauge']>[0];

/** Lo que Express agrega al pedido. */
type RoutedRequest = IncomingMessage & {
  originalUrl?: string;
  baseUrl?: string;
  route?: { path?: unknown };
};

const GAUGE_TIMEOUT_MS = 1_000;

const processMetrics = new WeakMap<ServiceMetrics, () => void>();

/** La usa `startMetricsServer`: deja temporizadores, así que no va en la creación. */
export function enableProcessMetrics(metrics: ServiceMetrics): void {
  processMetrics.get(metrics)?.();
}

/** El patrón de Express, nunca la URL, para acotar las etiquetas. */
function routeLabel({ baseUrl = '', route }: RoutedRequest): string {
  // Sin ruta, `baseUrl` puede ser la URL entera (middleware sobre todo). Y si
  // nada más calza, Express deja la del middleware comodín (`/{*splat}`).
  const path = route?.path;
  return typeof path === 'string' && !path.includes('{*')
    ? baseUrl + path
    : 'unmatched';
}

async function withTimeout<T>(read: () => T | Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('La lectura superó el tiempo límite')),
      GAUGE_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([Promise.resolve().then(read), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createServiceMetrics(options: {
  service: ServiceName;
  ignoreRoutes?: string[];
  logger?: Pick<Logger, 'warn'>;
}): ServiceMetrics {
  const { service, ignoreRoutes = [], logger } = options;
  const ignored = new Set(ignoreRoutes);
  const gauges: GaugeOptions[] = [];

  const createRegistry = () => {
    const registry = new Registry();
    registry.setDefaultLabels({ service });
    return registry;
  };
  const registry = createRegistry();

  const requests = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duración de los pedidos HTTP',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });
  const messages = new Counter({
    name: 'ticketera_messages_total',
    help: 'Mensajes consumidos, por resultado',
    labelNames: ['queue', 'type', 'outcome'],
    registers: [registry],
  });

  const observeRequest = (
    request: RoutedRequest,
    response: ServerResponse,
    seconds: number,
  ) => {
    const route = routeLabel(request);
    // La ruta ignorada puede rechazarse antes de llegar a su controlador.
    const url = request.originalUrl ?? request.url ?? '';
    const path = url.split('?', 1)[0] ?? '';
    if (
      [route, path].some(
        (value) => value.startsWith('/health/') || ignored.has(value),
      )
    ) {
      return;
    }
    requests.observe(
      {
        method: request.method ?? 'GET',
        route,
        status_code: response.writableFinished
          ? String(response.statusCode)
          : 'aborted',
      },
      seconds,
    );
  };

  // Cada lectura va en un registro nuevo: así la que falla no deja rastro y
  // dos consultas simultáneas no se pisan.
  const readGauge = async ({ name, help, labelNames, read }: GaugeOptions) => {
    try {
      const samples = await withTimeout(read);
      const temporary = createRegistry();
      const gauge = new Gauge({
        name,
        help,
        labelNames: labelNames ?? [],
        registers: [temporary],
      });
      for (const { labels = {}, value } of samples) gauge.set(labels, value);
      return await temporary.metrics();
    } catch (err) {
      logger?.warn({ err, metric: name }, 'No se pudo leer la métrica');
      return '';
    }
  };

  // Funciones sueltas: se pasan directo a `app.use` y a `onOutcome`.
  const metrics: ServiceMetrics = {
    httpMiddleware(request, response, next) {
      const start = process.hrtime.bigint();
      response.once('close', () => {
        try {
          const seconds = Number(process.hrtime.bigint() - start) / 1e9;
          observeRequest(request, response, seconds);
        } catch (err) {
          logger?.warn({ err }, 'No se pudo medir el pedido');
        }
      });
      next();
    },
    onMessage({ queue, type, outcome }) {
      try {
        messages.inc({ queue, type, outcome });
      } catch (err) {
        logger?.warn({ err }, 'No se pudo contar el mensaje');
      }
    },
    gauge(gaugeOptions) {
      gauges.push(gaugeOptions);
    },
    async render() {
      const parts = await Promise.all([
        registry.metrics(),
        ...gauges.map(readGauge),
      ]);
      return {
        contentType: registry.contentType,
        body: parts.filter(Boolean).join('\n'),
      };
    },
  };

  let processMetricsEnabled = false;
  processMetrics.set(metrics, () => {
    if (processMetricsEnabled) return;
    processMetricsEnabled = true;
    collectDefaultMetrics({ register: registry });
  });

  return metrics;
}
