import { Inject, Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import type { AmqpConnectionManager } from 'amqp-connection-manager';

export const AMQP_CONNECTION = Symbol('AMQP_CONNECTION');

@Injectable()
export class RabbitmqHealthIndicator {
  constructor(
    @Inject(AMQP_CONNECTION)
    private readonly connection: AmqpConnectionManager | null,
    private readonly indicators: HealthIndicatorService,
  ) {}

  check() {
    const indicator = this.indicators.check('rabbitmq');
    return this.connection?.isConnected() ? indicator.up() : indicator.down();
  }
}
