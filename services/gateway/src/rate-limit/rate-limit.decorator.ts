import { Reflector } from '@nestjs/core';

export type RateLimitCategory = 'guest' | 'login' | 'write' | 'read' | 'demo';

export const RateLimit = Reflector.createDecorator<RateLimitCategory>();
