import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  getInstanceId,
  SERVICE_METRICS,
  startMetricsServer,
  type ServiceMetrics,
} from '@ticketera/observability';
import { Logger, PinoLogger } from 'nestjs-pino';
import pino from 'pino';
import { AppModule } from './app.module';
import { readConfig, type ReservasConfig } from './config';
import { ReservasDatabase } from './db/database';
import { migrateDatabase } from './db/migrate';
import { seedSeats } from './seats/seed';

export async function createApp(
  config: ReservasConfig,
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(config),
    { bufferLogs: true, abortOnError: false },
  );
  app.disable('x-powered-by');
  app.useLogger(app.get(Logger));
  // Antes de `init`, para medir también lo que se rechaza sin llegar a una ruta.
  app.use(app.get<ServiceMetrics>(SERVICE_METRICS).httpMiddleware);

  try {
    const db = app.get(ReservasDatabase);
    await migrateDatabase(db);
    await seedSeats(db, config.SEED_FILE);
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const app = await createApp(config);
  app.enableShutdownHooks();
  try {
    await app.listen(config.PORT);
  } catch (error) {
    await app.close();
    throw error;
  }

  // Medir nunca rompe: sin el puerto de métricas, el servicio sigue.
  const { logger } = await app.resolve(PinoLogger);
  try {
    await startMetricsServer({
      metrics: app.get<ServiceMetrics>(SERVICE_METRICS),
      port: config.METRICS_PORT,
      logger,
    });
  } catch (err) {
    logger.warn({ err }, 'No se pudo abrir el puerto de métricas');
  }
}

if (require.main === module) {
  void bootstrap().catch((error: unknown) => {
    const logger = pino(
      {
        base: {
          service: 'reservas',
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
