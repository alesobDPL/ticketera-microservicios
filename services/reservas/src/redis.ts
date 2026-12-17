import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';

export const REDIS = Symbol('REDIS');

export class ReservasRedis extends Redis implements OnApplicationShutdown {
  constructor(connectionUrl: string) {
    super(connectionUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      commandTimeout: 1000,
    });
    const logger = new Logger(ReservasRedis.name);
    this.on('error', (error) => {
      logger.warn({ err: error, msg: 'Falló la conexión a Redis' });
    });
  }

  onApplicationShutdown(): void {
    this.disconnect();
  }
}
