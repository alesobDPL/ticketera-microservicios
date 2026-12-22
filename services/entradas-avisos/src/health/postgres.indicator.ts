import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { sql } from 'kysely';
import { EntradasDatabase } from '../db/database';

@Injectable()
export class PostgresHealthIndicator {
  constructor(
    private readonly db: EntradasDatabase,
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
