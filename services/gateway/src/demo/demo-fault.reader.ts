import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { DemoFaultSchema, type DemoFault } from '@ticketera/contracts';
import Redis from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

@Injectable()
export class DemoFaultReader implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(
    @Inject(GATEWAY_CONFIG) config: GatewayConfig,
    private readonly logger: PinoLogger,
  ) {
    this.redis = new Redis(config.REDIS_URL, {
      lazyConnect: true,
      connectTimeout: 500,
      commandTimeout: 500,
      maxRetriesPerRequest: 0,
      autoResendUnfulfilledCommands: false,
    });
  }

  async read(userId: string): Promise<DemoFault> {
    try {
      const fault = DemoFaultSchema.safeParse(
        await this.redis.get(`demo:fault:${userId}`),
      );
      return fault.success ? fault.data : 'none';
    } catch {
      this.logger.warn('Redis no responde al consultar el modo de falla');
      return 'none';
    }
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}
