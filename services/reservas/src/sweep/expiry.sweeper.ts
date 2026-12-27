import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { DemoTelemetry } from '@ticketera/messaging';
import { getInstanceId } from '@ticketera/observability';
import { sql } from 'kysely';
import type { ReservasConfig } from '../config';
import { ReservasDatabase } from '../db/database';
import type { ReservasRedis } from '../redis';
import { AvailabilityCache } from '../seats/availability.cache';
import { DEMO_TELEMETRY } from '../telemetry';
import { expireReservation } from './expire-reservation';

const LOCK_KEY = 'reservas:sweep-lock';
const LOCK_TTL_MS = 4500;
const BATCH_SIZE = 100;

@Injectable()
export class ExpirySweeper implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ExpirySweeper.name);
  private readonly instanceId = getInstanceId();
  private timer?: NodeJS.Timeout;
  private scheduledSweep?: Promise<void>;

  constructor(
    private readonly config: ReservasConfig,
    private readonly db: ReservasDatabase,
    private readonly redis: ReservasRedis,
    private readonly availability: AvailabilityCache,
    @Inject(DEMO_TELEMETRY) private readonly telemetry: DemoTelemetry,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SWEEP_ENABLED) return;

    this.timer = setInterval(() => {
      if (this.scheduledSweep) return;
      this.scheduledSweep = this.runOnce()
        .then(() => undefined)
        .catch((err: unknown) => {
          this.logger.error({ err, msg: 'Falló la vuelta del barrido' });
        })
        .finally(() => {
          this.scheduledSweep = undefined;
        });
    }, this.config.SWEEP_INTERVAL_MS);
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.scheduledSweep;
  }

  async runOnce(): Promise<{ expired: number; skipped: boolean }> {
    try {
      const lock = await this.redis.set(
        LOCK_KEY,
        this.instanceId,
        'PX',
        LOCK_TTL_MS,
        'NX',
      );
      if (lock === null) return { expired: 0, skipped: true };
    } catch (err) {
      this.logger.warn({
        err,
        msg: 'Redis no respondió, el barrido sigue sin lock',
      });
    }

    let expired = 0;
    let batchSize: number;
    const eventIds = new Set<string>();
    const deferredIds: string[] = [];

    try {
      do {
        const batch = await this.db.transaction().execute((trx) =>
          trx
            .selectFrom('reservations')
            .select(['id', 'event_id'])
            .where('status', 'in', ['HELD', 'PAYMENT_PENDING'])
            .where('expires_at', '<=', sql<Date>`now()`)
            .$if(deferredIds.length > 0, (query) =>
              query.where('id', '<>', sql<string>`all(${deferredIds}::uuid[])`),
            )
            .orderBy('expires_at')
            .limit(BATCH_SIZE)
            .forUpdate()
            .skipLocked()
            .execute(),
        );
        batchSize = batch.length;

        for (const { id } of batch) {
          try {
            const eventId = await this.expireReservation(id);
            if (eventId !== undefined) {
              expired += 1;
              eventIds.add(eventId);
              continue;
            }
          } catch (err) {
            this.logger.error({
              err,
              reservationId: id,
              msg: 'Falló el vencimiento de la reserva',
            });
          }
          // Las reservas omitidas o con error se reintentan en la próxima vuelta.
          deferredIds.push(id);
        }
      } while (batchSize === BATCH_SIZE);
    } finally {
      if (eventIds.size > 0) await this.availability.invalidate([...eventIds]);
    }

    return { expired, skipped: false };
  }

  private async expireReservation(id: string): Promise<string | undefined> {
    const outcome = await this.db
      .transaction()
      .execute((trx) => expireReservation(trx, { id, ignoreDeadline: false }));

    if (outcome.kind !== 'expired') {
      this.logger.debug({
        reservationId: id,
        msg:
          outcome.kind === 'skipped'
            ? 'Hay asientos de la reserva bloqueados'
            : 'La reserva ya no se puede vencer',
      });
      return;
    }

    this.telemetry.trace(outcome.trace);
    this.logger.log({
      correlationId: outcome.envelope.correlationId,
      reservationId: id,
      messageId: outcome.envelope.messageId,
      type: outcome.envelope.type,
    });
    return outcome.eventId;
  }
}
