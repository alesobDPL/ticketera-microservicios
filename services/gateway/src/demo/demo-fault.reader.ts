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

// Toma el turno de cobro, o devuelve los milisegundos que le quedan al de otra
// reserva. Atómico para que la clave no venza entre la escritura y la lectura.
const claim = `
if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2]) then
  return -1
end
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return -1
end
return redis.call('PTTL', KEYS[1])
`;

@Injectable()
export class DemoFaultReader implements OnModuleDestroy {
  private readonly redis: Redis;
  private readonly cooldownSeconds: number;

  constructor(
    @Inject(GATEWAY_CONFIG) config: GatewayConfig,
    private readonly logger: PinoLogger,
  ) {
    this.cooldownSeconds = config.DEMO_FAULT_CHARGE_COOLDOWN_SECONDS;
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

  /**
   * Segundos que faltan para iniciar otro cobro con falla, o `undefined` si
   * puede pagar. Repetir el pago de la misma reserva siempre pasa.
   */
  async claimCharge(
    userId: string,
    reservationId: string,
  ): Promise<number | undefined> {
    if (this.cooldownSeconds === 0) return undefined;
    try {
      const remaining = await this.redis.eval(
        claim,
        1,
        `demo:fault-charge:${userId}`,
        reservationId,
        this.cooldownSeconds,
      );
      // Hacia arriba: quien espere lo anunciado tiene que poder pagar.
      if (typeof remaining === 'number' && remaining >= 0)
        return Math.max(1, Math.ceil(remaining / 1000));
    } catch {
      this.logger.warn('Redis no responde al limitar los cobros con falla');
    }
    return undefined;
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
