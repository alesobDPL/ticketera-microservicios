import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { getInstanceId } from '@ticketera/observability';
import { Logger } from 'nestjs-pino';
import pino from 'pino';
import { AppModule } from './app.module';
import { readConfig, type EntradasConfig } from './config';
import { EntradasDatabase } from './db/database';
import { migrateDatabase } from './db/migrate';

export async function createApp(
  config: EntradasConfig,
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(config),
    {
      bufferLogs: true,
      abortOnError: false,
    },
  );
  app.disable('x-powered-by');
  app.useLogger(app.get(Logger));
  try {
    await migrateDatabase(app.get(EntradasDatabase));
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
}

if (require.main === module) {
  void bootstrap().catch((error: unknown) => {
    const logger = pino(
      {
        base: {
          service: 'entradas-avisos',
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
