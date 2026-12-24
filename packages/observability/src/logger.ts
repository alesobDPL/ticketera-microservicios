import { hostname } from 'node:os';
import { CORRELATION_HEADER, type ServiceName } from '@ticketera/contracts';
import type { Params } from 'nestjs-pino';
import type { DestinationStream } from 'pino';
import type { Options } from 'pino-http';
import { resolveCorrelationId, type CorrelationMode } from './correlation';

export function getInstanceId(): string {
  return process.env.INSTANCE_ID ?? hostname();
}

export function createLoggerParams(options: {
  service: ServiceName;
  correlation: CorrelationMode;
  level?: string;
  destination?: DestinationStream;
  debugPaths?: RegExp[];
}): Params {
  const { service, correlation, level, destination, debugPaths } = options;

  const pinoHttp: Options = {
    base: { service, instanceId: getInstanceId() },
    level: level ?? process.env.LOG_LEVEL ?? 'info',
    redact: [
      'req.headers.cookie',
      'req.headers.authorization',
      'req.headers["x-user-email"]',
      'res.headers["set-cookie"]',
    ],
    genReqId(request, response) {
      const id = resolveCorrelationId(
        request.headers[CORRELATION_HEADER],
        correlation,
      );
      response.setHeader(CORRELATION_HEADER, id);
      return id;
    },
    customProps: (request) => ({ correlationId: request.id }),
    mixin(_object, _level, logger) {
      return logger.bindings().correlationId === undefined
        ? { correlationId: null }
        : {};
    },
    autoLogging: {
      ignore(request) {
        const path = request.url?.split('?', 1)[0];
        return path === '/health/live' || path === '/health/ready';
      },
    },
    customLogLevel(request, response) {
      if (response.statusCode >= 500) return 'error';

      const path = request.url?.split('?', 1)[0] ?? '';
      const isDebugPath = debugPaths?.some(
        (pattern) => path.search(pattern) !== -1,
      );
      if (response.statusCode === 404 && isDebugPath) return 'debug';
      if (response.statusCode >= 400) return 'warn';
      return isDebugPath ? 'debug' : 'info';
    },
    formatters: {
      level: (label) => ({ level: label }),
    },
  };

  return { pinoHttp: destination ? [pinoHttp, destination] : pinoHttp };
}
