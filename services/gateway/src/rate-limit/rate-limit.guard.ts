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
import { RateLimit } from './rate-limit.decorator';
import { RateLimiter } from './rate-limiter';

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
    if (retryAfterSeconds === undefined) return true;

    http
      .getResponse<ServerResponse>()
      .setHeader('Retry-After', retryAfterSeconds);
    const { status, message } = ERROR_CODES.rate_limited;
    throw new HttpException(
      {
        error: {
          code: 'rate_limited',
          message: message.replace('N', String(retryAfterSeconds)),
          retryAfterSeconds,
        },
      },
      status,
    );
  }
}
