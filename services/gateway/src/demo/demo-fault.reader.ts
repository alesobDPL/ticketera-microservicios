import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  DEMO_FAULT_TTL_SECONDS,
  DemoFaultSchema,
  type DemoFault,
  type DemoFaultState,
} from '@ticketera/contracts';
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

  async write(userId: string, mode: DemoFault): Promise<DemoFaultState> {
    const key = `demo:fault:${userId}`;
    if (mode === 'none') {
      await this.redis.del(key);
      return { mode, secondsLeft: 0 };
    }
    await this.redis.set(key, mode, 'EX', DEMO_FAULT_TTL_SECONDS);
    return { mode, secondsLeft: DEMO_FAULT_TTL_SECONDS };
  }

  async state(userId: string): Promise<DemoFaultState> {
    const none = { mode: 'none' as const, secondsLeft: 0 };
    const key = `demo:fault:${userId}`;
    try {
      const fault = DemoFaultSchema.safeParse(await this.redis.get(key));
      if (!fault.success || fault.data === 'none') return none;
      const ttl = await this.redis.ttl(key);
      // -2: venció entre las dos lecturas; -1: clave sin vencimiento.
      if (ttl === -2) return none;
      return {
        mode: fault.data,
        secondsLeft: ttl === -1 ? DEMO_FAULT_TTL_SECONDS : ttl,
      };
    } catch {
      this.logger.warn('Redis no responde al consultar el modo de falla');
      return none;
    }
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}
