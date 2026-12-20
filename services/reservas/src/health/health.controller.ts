import { Controller, Get, Inject, Injectable } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
} from '@nestjs/terminus';
import type Redis from 'ioredis';
import { sql } from 'kysely';
import { ReservasDatabase } from '../db/database';
import { REDIS } from '../redis';
import { RabbitmqHealthIndicator } from './rabbitmq.indicator';

@Injectable()
export class PostgresHealthIndicator {
  constructor(
    private readonly db: ReservasDatabase,
    private readonly indicators: HealthIndicatorService,
  ) {}

  async check() {
    const indicator = this.indicators.check('postgres');
    try {
      await sql`select 1`.execute(this.db);
      return indicator.up();
    } catch {
      return indicator.down();
    }
  }
}

@Injectable()
export class RedisHealthIndicator {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly indicators: HealthIndicatorService,
  ) {}

  async check() {
    const indicator = this.indicators.check('redis');
    try {
      await this.redis.ping();
      return indicator.up();
    } catch {
      return indicator.down();
    }
  }
}

@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly postgres: PostgresHealthIndicator,
    private readonly redis: RedisHealthIndicator,
    private readonly rabbitmq: RabbitmqHealthIndicator,
  ) {}

  @Get('live')
  @HealthCheck()
  live() {
    return this.health.check([]);
  }

  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.postgres.check(),
      () => this.redis.check(),
      () => this.rabbitmq.check(),
    ]);
  }
}
