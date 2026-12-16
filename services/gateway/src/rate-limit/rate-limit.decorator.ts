import { Reflector } from '@nestjs/core';

export type RateLimitCategory = 'guest' | 'login' | 'write' | 'read';

export const RateLimit = Reflector.createDecorator<RateLimitCategory>();
