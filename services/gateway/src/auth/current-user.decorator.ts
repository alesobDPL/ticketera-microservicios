import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { SessionRequest } from './session.middleware';
import type { SessionUser } from './session.service';

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): SessionUser | undefined =>
    context.switchToHttp().getRequest<SessionRequest>().user,
);
