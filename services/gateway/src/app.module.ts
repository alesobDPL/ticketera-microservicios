import {
  Module,
  type DynamicModule,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { TerminusModule } from '@nestjs/terminus';
import {
  createLoggerParams,
  createServiceMetrics,
  SERVICE_METRICS,
} from '@ticketera/observability';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import { AuthController } from './auth/auth.controller';
import { MeController } from './auth/me.controller';
import { RequireSessionGuard } from './auth/require-session.guard';
import { SessionMiddleware } from './auth/session.middleware';
import { SessionService } from './auth/session.service';
import { UsersRepository } from './auth/users.repository';
import { EventosClient } from './catalog/eventos.client';
import { EventsController } from './catalog/events.controller';
import { GATEWAY_CONFIG, type GatewayConfig } from './config';
import { GatewayDatabase } from './db/database';
import { DemoFaultReader } from './demo/demo-fault.reader';
import { DemoTracesRuntime } from './demo/demo-traces.runtime';
import { DemoController } from './demo/demo.controller';
import { HealthController } from './health/health.controller';
import { PostgresIndicator } from './health/postgres.indicator';
import { RedisIndicator } from './health/redis.indicator';
import { RateLimitGuard } from './rate-limit/rate-limit.guard';
import { RateLimiter } from './rate-limit/rate-limiter';
import { ReservasClient } from './reservations/reservas.client';
import { ReservationsController } from './reservations/reservations.controller';
import { EntradasClient } from './tickets/entradas.client';
import { TicketsController } from './tickets/tickets.controller';

@Module({
  controllers: [
    EventsController,
    HealthController,
    AuthController,
    MeController,
    ReservationsController,
    TicketsController,
    DemoController,
  ],
  providers: [
    EventosClient,
    ReservasClient,
    EntradasClient,
    PostgresIndicator,
    RedisIndicator,
    UsersRepository,
    SessionService,
    RequireSessionGuard,
    RateLimiter,
    DemoFaultReader,
    DemoTracesRuntime,
    { provide: APP_GUARD, useClass: RateLimitGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(SessionMiddleware).forRoutes('{*path}');
  }

  static register(config: GatewayConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        TerminusModule,
        JwtModule.register({
          secret: config.JWT_SECRET,
          signOptions: { algorithm: 'HS256', expiresIn: '12h' },
          verifyOptions: { algorithms: ['HS256'] },
        }),
        LoggerModule.forRoot(
          createLoggerParams({
            service: 'gateway',
            correlation: 'origin',
            level: config.LOG_LEVEL,
            debugPaths: [
              /^\/events\/[^/]+\/seats$/,
              /^\/reservations\/active$/,
              /^\/reservations\/[^/]+$/,
              /^\/reservations\/[^/]+\/email$/,
              /^\/tickets$/,
              /^\/demo\/stream$/,
            ],
          }),
        ),
      ],
      providers: [
        { provide: GATEWAY_CONFIG, useValue: config },
        {
          provide: SERVICE_METRICS,
          useFactory: (logger: PinoLogger) =>
            createServiceMetrics({
              service: 'gateway',
              // Un stream de minutos falsearía la latencia.
              ignoreRoutes: ['/demo/stream'],
              logger: logger.logger,
            }),
          inject: [PinoLogger],
        },
        {
          provide: GatewayDatabase,
          useFactory: () => new GatewayDatabase(config.DATABASE_URL),
        },
      ],
    };
  }
}
