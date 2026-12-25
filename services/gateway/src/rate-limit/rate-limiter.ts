import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';
import type { RateLimitCategory } from './rate-limit.decorator';

// Incremento y vencimiento atómicos para que un corte no deje contadores sin TTL.
const increment = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
if count > tonumber(ARGV[2]) then
  return redis.call('TTL', KEYS[1])
end
return -1
`;

const limitFields = {
  guest: 'RATE_LIMIT_GUEST',
  login: 'RATE_LIMIT_LOGIN',
  write: 'RATE_LIMIT_WRITE',
  read: 'RATE_LIMIT_READ',
  demo: 'RATE_LIMIT_DEMO',
} as const;

@Injectable()
export class RateLimiter implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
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

  async retryAfter(
    category: RateLimitCategory,
    source: 'u' | 'ip',
    id: string,
  ): Promise<number | undefined> {
    const [maximum, seconds] = this.config[limitFields[category]]
      .split('/')
      .map(Number);
    const now = Math.floor(Date.now() / 1000);
    const start = now - (now % seconds);
    const key = `rl:${category}:${source}:${id}:${start}`;
    try {
      const ttl = await this.redis.eval(
        increment,
        1,
        key,
        start + seconds - now,
        maximum,
      );
      if (typeof ttl === 'number' && ttl >= 0) return Math.max(1, ttl);
    } catch {
      this.logger.warn({ category }, 'Redis no responde al limitador de tasa');
    }
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}
