import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  SESSION_COOKIE,
  UserTypeSchema,
  type UserType,
} from '@ticketera/contracts';
import type cookieParser from 'cookie-parser';
import { z } from 'zod';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

export interface SessionUser {
  id: string;
  type: UserType;
}

export type SessionResponse = Parameters<ReturnType<typeof cookieParser>>[1];

const sessionClaims = z.object({
  sub: z.uuid(),
  type: UserTypeSchema,
  exp: z.int(),
});
const sessionDurationMs = 12 * 60 * 60 * 1000;

@Injectable()
export class SessionService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  async read(token: string): Promise<SessionUser | undefined> {
    try {
      const claims = sessionClaims.safeParse(await this.jwt.verifyAsync(token));
      if (claims.success)
        return { id: claims.data.sub, type: claims.data.type };
    } catch {
      return undefined;
    }
  }

  async start(response: SessionResponse, user: SessionUser): Promise<void> {
    const token = await this.jwt.signAsync({ sub: user.id, type: user.type });
    this.setCookie(response, token, sessionDurationMs);
  }

  end(response: SessionResponse): void {
    this.setCookie(response, '', 0);
  }

  private setCookie(
    response: SessionResponse,
    value: string,
    maxAge: number,
  ): void {
    response.cookie(SESSION_COOKIE, value, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: this.config.COOKIE_SECURE,
      maxAge,
    });
  }
}
