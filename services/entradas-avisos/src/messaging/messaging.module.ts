import {
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import {
  createAmqpConnection,
  createIdempotentConsumer,
  type AfterCommit,
  type DemoTelemetry,
  type TraceInput,
} from '@ticketera/messaging';
import { SERVICE_METRICS, type ServiceMetrics } from '@ticketera/observability';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Transaction } from 'kysely';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { ENTRADAS_CONFIG, type EntradasConfig } from '../config';
import { EntradasDatabase, type Database } from '../db/database';
import { AMQP_CONNECTION, RabbitmqHealthIndicator } from '../health/rabbitmq.indicator';
import { DEMO_TELEMETRY } from '../telemetry';
import { ConfirmedHandler } from './confirmed.handler';
import { DemoExpiredHandler } from './demo-expired.handler';

/**
 * Abre el canal del consumidor al iniciar la aplicación y lo cierra al
 * destruirla. `createIdempotentConsumer` arma la topología (cola, DLX, DLQ,
 * bindings, prefetch) y la idempotencia por `processed_messages`; este
 * bootstrap solo decide, por `envelope.type`, a cuál de los dos handlers
 * despachar dentro de la misma transacción.
 */
@Injectable()
class MessagingBootstrap implements OnApplicationBootstrap, OnModuleDestroy {
  private channel: ChannelWrapper | undefined;

  constructor(
    @Inject(AMQP_CONNECTION) private readonly connection: AmqpConnectionManager,
    private readonly db: EntradasDatabase,
    private readonly confirmedHandler: ConfirmedHandler,
    private readonly demoExpiredHandler: DemoExpiredHandler,
    @Inject(DEMO_TELEMETRY) private readonly telemetry: DemoTelemetry,
    @InjectPinoLogger(MessagingBootstrap.name) private readonly logger: PinoLogger,
    @Inject(SERVICE_METRICS) private readonly metrics: ServiceMetrics,
  ) {}

  onApplicationBootstrap(): void {
    this.channel = createIdempotentConsumer({
      db: this.db,
      connection: this.connection,
      queue: {
        service: 'entradas-avisos',
        queue: 'events',
        bindings: ['reservation.confirmed', 'reservation.demo_expired'],
        prefetch: 10,
      },
      logger: this.logger,
      onOutcome: this.metrics.onMessage,
      handle: (trx, envelope) => this.dispatch(trx, envelope),
    });
  }

  private async dispatch(
    trx: Transaction<Database>,
    envelope: Parameters<Parameters<typeof createIdempotentConsumer>[0]['handle']>[1],
  ): Promise<void | AfterCommit> {
    switch (envelope.type) {
      case 'reservation.confirmed': {
        await this.confirmedHandler.handle(trx, envelope);
        const { userId, reservationId, seats } = envelope.payload;
        const count = seats.length;
        return this.traceAfterCommit(userId, reservationId, envelope.correlationId, [
          {
            step: 'entradas',
            status: 'ok',
            detail: count === 1 ? '1 entrada emitida' : `${count} entradas emitidas`,
          },
          { step: 'avisos', status: 'started', detail: 'Correo en cola' },
        ]);
      }
      case 'reservation.demo_expired': {
        await this.demoExpiredHandler.handle(trx, envelope);
        const { userId, reservationId } = envelope.payload;
        return this.traceAfterCommit(userId, reservationId, envelope.correlationId, [
          { step: 'entradas', status: 'failed', detail: 'Entradas vencidas: Demo vencida' },
        ]);
      }
      default:
        // La cola solo está ligada a esas dos claves de ruteo; un tipo
        // distinto no debería llegar aquí. Si llegara, se registra y se deja
        // pasar sin reintento: handle() no tiene acceso al canal para
        // rechazarlo directamente, y relanzar el error lo reencolaría.
        this.logger.warn(
          { messageId: envelope.messageId, type: envelope.type, correlationId: envelope.correlationId },
          'Tipo de mensaje no esperado en esta cola',
        );
        return;
    }
  }

  /** Sin `userId` no hay a quién mostrar la traza. */
  private traceAfterCommit(
    userId: string | undefined,
    reservationId: string,
    correlationId: string,
    steps: Array<Pick<TraceInput, 'step' | 'status' | 'detail'>>,
  ): AfterCommit | undefined {
    if (!userId) return undefined;
    return async () => {
      for (const step of steps) {
        this.telemetry.trace({ ...step, userId, reservationId, correlationId });
      }
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close();
    await this.connection.close();
  }
}

@Module({
  imports: [TerminusModule],
  providers: [
    {
      provide: AMQP_CONNECTION,
      useFactory: (config: EntradasConfig, logger: PinoLogger) =>
        createAmqpConnection({ url: config.RABBITMQ_URL, logger }),
      inject: [ENTRADAS_CONFIG, PinoLogger],
    },
    RabbitmqHealthIndicator,
    ConfirmedHandler,
    DemoExpiredHandler,
    MessagingBootstrap,
  ],
  exports: [AMQP_CONNECTION, RabbitmqHealthIndicator],
})
export class MessagingModule {}
