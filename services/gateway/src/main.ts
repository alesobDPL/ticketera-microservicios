import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  getInstanceId,
  SERVICE_METRICS,
  startMetricsServer,
  type ServiceMetrics,
} from '@ticketera/observability';
import cookieParser from 'cookie-parser';
import { Logger, PinoLogger } from 'nestjs-pino';
import pino from 'pino';
import { AppModule } from './app.module';
import { seedUsers } from './auth/users.seed';
import { readConfig, type GatewayConfig } from './config';
import { GatewayDatabase } from './db/database';
import { migrateDatabase } from './db/migrate';

// El middleware de sesión cubre todo con un comodín, y Express lo deja como la
// ruta de lo que no calza con ningún controlador: se quita antes de medir.
function measureRequests(metrics: ServiceMetrics) {
  return (
    request: IncomingMessage & { route?: { path?: unknown } },
    response: ServerResponse,
    next: () => void,
  ): void => {
    // Se registra antes que la escucha de las métricas, así corre primero.
    response.once('close', () => {
      if (String(request.route?.path).includes('{*')) request.route = undefined;
    });
    metrics.httpMiddleware(request, response, next);
  };
}

export async function createApp(
  config: GatewayConfig,
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(config),
    {
      bufferLogs: true,
      abortOnError: false,
    },
  );
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(measureRequests(app.get<ServiceMetrics>(SERVICE_METRICS)));
  app.use(cookieParser());
  app.useLogger(app.get(Logger));
  return app;
}

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const app = await createApp(config);
  app.enableShutdownHooks();
  try {
    const db = app.get(GatewayDatabase);
    await migrateDatabase(db);
    await seedUsers(db, config);
    await app.listen(config.PORT, '0.0.0.0');
  } catch (error) {
    await app.close();
    throw error;
  }
  const { logger } = await app.resolve(PinoLogger);
  try {
    await startMetricsServer({
      metrics: app.get<ServiceMetrics>(SERVICE_METRICS),
      port: config.METRICS_PORT,
      logger,
    });
  } catch (error) {
    logger.warn({ err: error }, 'No se pudo abrir el puerto de métricas');
  }
}

if (require.main === module) {
  void bootstrap().catch((error: unknown) => {
    const logger = pino(
      {
        base: {
          service: 'gateway',
          instanceId: getInstanceId(),
          correlationId: null,
        },
        formatters: { level: (label) => ({ level: label }) },
      },
      process.stderr,
    );
    logger.error({ err: error }, 'No se pudo iniciar el servicio');
    process.exitCode = 1;
  });
}
