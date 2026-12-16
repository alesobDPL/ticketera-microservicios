import { randomUUID } from 'node:crypto';
import { createParamDecorator } from '@nestjs/common';
import { isCorrelationId } from '@ticketera/contracts';

export type CorrelationMode = 'origin' | 'propagate';

export function resolveCorrelationId(
  incoming: string | string[] | undefined,
  mode: CorrelationMode,
): string {
  if (mode === 'origin') {
    return randomUUID();
  }

  const id = Array.isArray(incoming) ? incoming[0] : incoming;
  return isCorrelationId(id) ? id : randomUUID();
}

export const CorrelationId: () => ParameterDecorator = createParamDecorator(
  (_data: unknown, context) =>
    context.switchToHttp().getRequest<{ id: string }>().id,
);
