import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { Pool } from 'pg';
import { GATEWAY_CONFIG, type GatewayConfig } from '../config';

@Injectable()
export class PostgresIndicator implements OnModuleDestroy {
  private readonly pool: Pool;
  private readonly logger = new Logger(PostgresIndicator.name);

  constructor(
    @Inject(GATEWAY_CONFIG) config: GatewayConfig,
    private readonly health: HealthIndicatorService,
  ) {
    this.pool = new Pool({
      connectionString: config.DATABASE_URL,
      connectionTimeoutMillis: 1000,
      query_timeout: 1000,
    });
    this.pool.on('error', (error) => this.logger.warn(error.message));
  }

  async check() {
    const indicator = this.health.check('postgres');
    try {
      await this.pool.query('select 1');
      return indicator.up();
    } catch {
      return indicator.down();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
