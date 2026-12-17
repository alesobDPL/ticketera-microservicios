import {
  Body,
  Controller,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ERROR_CODES,
  LoginRequestSchema,
  MeSchema,
  type Me,
} from '@ticketera/contracts';
import { verify } from 'argon2';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { SessionService, type SessionResponse } from './session.service';
import { UsersRepository } from './users.repository';

// Argon2id con el mismo costo que los hashes generados por el seed.
const dummyHash =
  '$argon2id$v=19$m=65536,t=3,p=4$CWPOVGfM/C7HC5W3pzKXiQ$iC7E0viZdb7oeI+W5tqk4ri8oMwBlVhUG1HAxh3ni/s';

function invalidCredentials(): UnauthorizedException {
  return new UnauthorizedException({
    error: {
      code: 'invalid_credentials',
      message: ERROR_CODES.invalid_credentials.message,
    },
  });
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly users: UsersRepository,
    private readonly sessions: SessionService,
    @Inject(GATEWAY_CONFIG) private readonly config: GatewayConfig,
  ) {}

  @Post('guest')
  @RateLimit('guest')
  async guest(
    @Res({ passthrough: true }) response: SessionResponse,
  ): Promise<Me> {
    const user = await this.users.createGuest();
    await this.sessions.start(response, user);
    return MeSchema.parse({ user });
  }

  @Post('login')
  @HttpCode(200)
  @RateLimit('login')
  async login(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: SessionResponse,
  ): Promise<Me> {
    if (!this.config.FIXED_LOGIN_ENABLED) {
      throw new NotFoundException({
        error: { code: 'not_found', message: ERROR_CODES.not_found.message },
      });
    }
    const credentials = LoginRequestSchema.safeParse(body);
    if (!credentials.success) throw invalidCredentials();

    const { email, password } = credentials.data;
    const user = await this.users.findFixedByEmail(email);
    const matches = await verify(user?.password_hash ?? dummyHash, password);
    if (!user?.password_hash || !matches) throw invalidCredentials();

    await this.sessions.start(response, user);
    return MeSchema.parse({ user });
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) response: SessionResponse): void {
    this.sessions.end(response);
  }
}
