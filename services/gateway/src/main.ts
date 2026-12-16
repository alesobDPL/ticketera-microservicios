import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { getInstanceId } from '@ticketera/observability';
import cookieParser from 'cookie-parser';
import { Logger } from 'nestjs-pino';
import pino from 'pino';
import { AppModule } from './app.module';
import { seedUsers } from './auth/users.seed';
import { readConfig, type GatewayConfig } from './config';
import { GatewayDatabase } from './db/database';
import { migrateDatabase } from './db/migrate';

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
