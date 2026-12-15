import { z } from 'zod';

export const CORRELATION_HEADER = 'x-correlation-id';

const canonicalUuid = z.regexes.uuid();

export function isCorrelationId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    canonicalUuid.test(value)
  );
}
