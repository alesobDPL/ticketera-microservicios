import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { getInstanceId } from '@ticketera/observability';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import { buildEnvelope, writeOutbox } from '@ticketera/messaging';
import { sql } from 'kysely';
import type { ReservasConfig } from '../config';
import { ReservasDatabase } from '../db/database';
import type { ReservasRedis } from '../redis';
import { AvailabilityCache } from '../seats/availability.cache';
import { releaseSeats } from '../seats/seats.repository';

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
    const result = await this.db.transaction().execute(async (trx) => {
      const reservation = await trx
        .selectFrom('reservations')
        .select([
          'event_id',
          'status',
          'correlation_id',
          sql<boolean>`expires_at <= now()`.as('expired'),
        ])
        .where('id', '=', id)
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();

      if (
        !reservation ||
        (reservation.status !== 'HELD' &&
          reservation.status !== 'PAYMENT_PENDING') ||
        !reservation.expired
      ) {
        this.logger.debug({
          reservationId: id,
          msg: 'La reserva ya no se puede vencer',
        });
        return;
      }

      const eventId = reservation.event_id;
      const seats = trx
        .selectFrom('event_seats')
        .where('event_id', '=', eventId)
        .where('reservation_id', '=', id);
      const { count } = await seats
        .select(sql<number>`count(*)::int`.as('count'))
        .executeTakeFirstOrThrow();
      const lockedSeats = await seats
        .select('seat_id')
        .orderBy('seat_id')
        .forUpdate()
        .skipLocked()
        .execute();
      if (lockedSeats.length !== count) {
        this.logger.debug({
          reservationId: id,
          msg: 'Hay asientos de la reserva bloqueados',
        });
        return;
      }

      // releaseSeats reutiliza los bloqueos de asiento que ya tiene esta transacción.
      await releaseSeats(trx, id, eventId);
      const reason =
        reservation.status === 'HELD' ? 'hold_expired' : 'payment_expired';
      await trx
        .updateTable('reservations')
        .set({ status: 'EXPIRED', status_reason: reason })
        .where('id', '=', id)
        .execute();
      const message = buildEnvelope({
        type: MESSAGE_TYPES.RESERVATION_EXPIRED,
        correlationId: reservation.correlation_id,
        payload: { reservationId: id, eventId, reason },
      });
      await writeOutbox(trx, message);
      return { eventId, message };
    });
    if (result) {
      const { message } = result;
      this.logger.log({
        correlationId: message.correlationId,
        reservationId: id,
        messageId: message.messageId,
        type: message.type,
      });
      return result.eventId;
    }
  }
}
