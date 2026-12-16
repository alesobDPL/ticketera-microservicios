import type { IncomingMessage } from 'node:http';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import { SESSION_COOKIE } from '@ticketera/contracts';
import { SessionService, type SessionUser } from './session.service';

export interface SessionRequest extends IncomingMessage {
  cookies?: Record<string, unknown>;
  user?: SessionUser;
}

@Injectable()
export class SessionMiddleware implements NestMiddleware {
  constructor(private readonly sessions: SessionService) {}

  async use(
    request: SessionRequest,
    _response: unknown,
    next: () => void,
  ): Promise<void> {
    const token = request.cookies?.[SESSION_COOKIE];
    if (typeof token === 'string' && token) {
      request.user = await this.sessions.read(token);
    }
    next();
  }
}
