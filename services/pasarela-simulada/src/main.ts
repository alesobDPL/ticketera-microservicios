import 'reflect-metadata';
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Module({})
class AppModule {}

const logger = new Logger('pasarela-simulada');

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { abortOnError: false });
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 0));
  logger.log('Servicio iniciado sin lógica de negocio');
}

void bootstrap().catch((error: unknown) => {
  logger.error('No se pudo iniciar el servicio', error);
  process.exitCode = 1;
});
