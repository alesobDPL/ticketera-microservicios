import type { ServerResponse } from 'node:http';
import {
  HttpException,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES } from '@ticketera/contracts';
import type { SessionRequest } from '../auth/session.middleware';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';
import { clientIp } from './client-ip';
import { clientKey } from './client-key';
import { RateLimit, type RateLimitCategory } from './rate-limit.decorator';
import { RateLimiter, type Cap } from './rate-limiter';

function limitError(
  code: 'rate_limited' | 'guest_limit_reached' | 'limits_unavailable',
  retryAfterSeconds?: number,
): HttpException {
  const { status, message } = ERROR_CODES[code];
  return new HttpException(
    {
      error: {
        code,
        // Solo este texto lleva los segundos en el lugar de la N.
        message:
          code === 'rate_limited'
            ? message.replace('N', String(retryAfterSeconds))
            : message,
        retryAfterSeconds,
      },
    },
    status,
  );
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimiter,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const category = this.reflector.get(RateLimit, context.getHandler());
    if (!category || (category === 'login' && !this.config.FIXED_LOGIN_ENABLED))
      return true;

    const http = context.switchToHttp();
    const request = http.getRequest<SessionRequest>();
    const user =
      category === 'guest' || category === 'login' ? undefined : request.user;
    const retryAfterSeconds = await this.limiter.retryAfter(
      category,
      user ? 'u' : 'ip',
      user?.id ?? clientIp(request, this.config.TRUST_PROXY),
    );
    const response = http.getResponse<ServerResponse>();
    if (retryAfterSeconds !== undefined) {
      response.setHeader('Retry-After', retryAfterSeconds);
      throw limitError('rate_limited', retryAfterSeconds);
    }

    await this.applyCaps(category, request, response);
    return true;
  }

  // Se llega solo si pasó el límite propio, y el primer tope que rechaza corta:
  // así lo rechazado no gasta los cupos siguientes.
  private async applyCaps(
    category: RateLimitCategory,
    request: SessionRequest,
    response: ServerResponse,
  ): Promise<void> {
    if (category === 'guest') {
      const key = clientKey(request, this.config);
      await this.applyCap(response, 'guest_daily', key);
      return;
    }
    // Este guard corre antes que la sesión obligatoria: sin mirarla, un anónimo
    // gastaría el cupo de todos.
    if (category !== 'write' || !request.user) return;
    await this.applyCap(response, 'write_ip', clientKey(request, this.config));
    await this.applyCap(response, 'write_global');
  }

  private async applyCap(
    response: ServerResponse,
    cap: Cap,
    id?: string,
  ): Promise<void> {
    const outcome = await this.limiter.capRetryAfter(cap, id);
    if (outcome === undefined) return;
    // Lo que protege el disco no se salta cuando no se puede contar.
    if (outcome === 'unavailable') throw limitError('limits_unavailable');

    response.setHeader('Retry-After', outcome);
    // Sin los segundos en el cuerpo: `web` anunciaría una espera de horas.
    if (cap === 'guest_daily') throw limitError('guest_limit_reached');
    throw limitError('rate_limited', outcome);
  }
}
