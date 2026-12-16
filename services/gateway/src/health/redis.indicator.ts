import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import Redis from 'ioredis';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

@Injectable()
export class RedisIndicator implements OnModuleDestroy {
  private readonly redis: Redis;
  private readonly logger = new Logger(RedisIndicator.name);

  constructor(
    @Inject(GATEWAY_CONFIG) config: GatewayConfig,
    private readonly health: HealthIndicatorService,
  ) {
    this.redis = new Redis(config.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      commandTimeout: 1000,
    });
    this.redis.on('error', (error) => this.logger.warn(error.message));
  }

  async check() {
    const indicator = this.health.check('redis');
    try {
      return (await this.redis.ping()) === 'PONG'
        ? indicator.up()
        : indicator.down();
    } catch {
      return indicator.down();
    }
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}
