import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { getInstanceId } from '@ticketera/observability';
import { Logger } from 'nestjs-pino';
import pino from 'pino';
import { AppModule } from './app.module';
import { seedCatalog } from './catalog/seed';
import { readConfig } from './config';
import { CatalogDatabase } from './db/database';
import { migrateDatabase } from './db/migrate';

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const app = await NestFactory.create(AppModule.register(config), {
    bufferLogs: true,
    abortOnError: false,
  });
  app.useLogger(app.get(Logger));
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
}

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
