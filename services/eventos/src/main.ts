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
import { seedCatalog } from './catalog/seed';
import { readConfig, type Config } from './config';
import { CatalogDatabase } from './db/database';
import { migrateDatabase } from './db/migrate';

export async function createApp(
  config: Config,
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(config),
    { bufferLogs: true, abortOnError: false },
  );
  app.useLogger(app.get(Logger));
  // Antes de `init`, para medir también lo que se rechaza sin llegar a una ruta.
  app.use(app.get<ServiceMetrics>(SERVICE_METRICS).httpMiddleware);
  return app;
}

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const app = await createApp(config);
  app.enableShutdownHooks();

  try {
    const db = app.get(CatalogDatabase);
    if (config.MIGRATE_ON_START) {
      await migrateDatabase(db);
    }
    if (config.SEED_ON_START) {
      await seedCatalog(db, config.SEED_FILE);
    }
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
          service: 'eventos',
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
