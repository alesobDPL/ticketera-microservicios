import {
  Controller,
  Get,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ERROR_CODES, MeSchema, type Me } from '@ticketera/contracts';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { CurrentUser } from './current-user.decorator';
import { RequireSessionGuard } from './require-session.guard';
import type { SessionUser } from './session.service';
import { UsersRepository } from './users.repository';

@Controller('me')
export class MeController {
  constructor(private readonly users: UsersRepository) {}

  @Get()
  @RateLimit('read')
  @UseGuards(RequireSessionGuard)
  async me(@CurrentUser() session: SessionUser): Promise<Me> {
    const user = await this.users.findById(session.id);
    if (!user || user.type !== session.type) {
      throw new UnauthorizedException({
        error: {
          code: 'unauthorized',
          message: ERROR_CODES.unauthorized.message,
        },
      });
    }
    return MeSchema.parse({ user });
  }
}
