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

// Topes que se suman al límite propio. Se apagan con 0.
const caps = {
  guest_daily: {
    field: 'RATE_LIMIT_GUEST_DAILY',
    prefix: 'rl:guest_daily:ip',
  },
  write_ip: { field: 'RATE_LIMIT_WRITE_IP', prefix: 'rl:write_ip' },
  write_global: {
    field: 'RATE_LIMIT_WRITE_GLOBAL',
    prefix: 'rl:write_global',
  },
} as const;

export type Cap = keyof typeof caps;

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
    try {
      return await this.count(
        `rl:${category}:${source}:${id}`,
        this.config[limitFields[category]],
      );
    } catch {
      this.logger.warn({ category }, 'Redis no responde al limitador de tasa');
    }
  }

  /**
   * Cuenta el pedido en un tope. Devuelve los segundos que faltan si se superó,
   * `'unavailable'` si no se puede saber y `undefined` si pasa o está apagado.
   */
  async capRetryAfter(
    cap: Cap,
    id?: string,
  ): Promise<number | 'unavailable' | undefined> {
    const { field, prefix } = caps[cap];
    const limit = this.config[field];
    if (limit === '0') return;
    try {
      return await this.count(id ? `${prefix}:${id}` : prefix, limit);
    } catch {
      this.logger.warn({ cap }, 'Redis no responde a un tope de uso');
      return 'unavailable';
    }
  }

  // Ventana fija: la clave termina en el inicio de la ventana.
  private async count(
    name: string,
    limit: string,
  ): Promise<number | undefined> {
    const [maximum, seconds] = limit.split('/').map(Number);
    const now = Math.floor(Date.now() / 1000);
    const start = now - (now % seconds);
    const ttl = await this.redis.eval(
      increment,
      1,
      `${name}:${start}`,
      start + seconds - now,
      maximum,
    );
    if (typeof ttl === 'number' && ttl >= 0) return Math.max(1, ttl);
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}
