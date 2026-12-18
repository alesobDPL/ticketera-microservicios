import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { sql } from 'kysely';
import { PagosDatabase } from '../db/database';

@Injectable()
export class PostgresHealthIndicator {
  constructor(
    private readonly db: PagosDatabase,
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
