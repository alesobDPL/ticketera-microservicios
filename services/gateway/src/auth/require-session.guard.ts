import {
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ERROR_CODES } from '@ticketera/contracts';
import type { SessionRequest } from './session.middleware';

@Injectable()
export class RequireSessionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!context.switchToHttp().getRequest<SessionRequest>().user) {
      throw new UnauthorizedException({
        error: {
          code: 'unauthorized',
          message: ERROR_CODES.unauthorized.message,
        },
      });
    }
    return true;
  }
}
