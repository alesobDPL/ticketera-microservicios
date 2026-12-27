import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { getInstanceId } from '@ticketera/observability';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import {
  buildEnvelope,
  writeOutbox,
  type DemoTelemetry,
} from '@ticketera/messaging';
import { sql } from 'kysely';
import type { ReservasConfig } from '../config';
import { ReservasDatabase } from '../db/database';
import type { ReservasRedis } from '../redis';
import { AvailabilityCache } from '../seats/availability.cache';
import { releaseSeats } from '../seats/seats.repository';
import { DEMO_TELEMETRY } from '../telemetry';

const LOCK_KEY = 'reservas:demo-sweep-lock';
const LOCK_TTL_MS = 4500;
const BATCH_SIZE = 100;

/**
 * Pasa a `DEMO_EXPIRED` las compras confirmadas de invitados con más de
 * `GUEST_PURCHASE_TTL_MIN` minutos. Es un barrido independiente de
 * `ExpirySweeper` (transición distinta, CONFIRMED -> DEMO_EXPIRED, con su
 * propio lock de Redis) y no cambia el resultado de `ExpirySweeper.runOnce()`.
 * `status_reason` no se toca: queda en `confirmed`.
 */
@Injectable()
export class DemoExpirySweeper
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DemoExpirySweeper.name);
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
    if (this.config.GUEST_PURCHASE_TTL_MIN <= 0) return;

    this.timer = setInterval(() => {
      if (this.scheduledSweep) return;
      this.scheduledSweep = this.runOnce()
        .then(() => undefined)
        .catch((err: unknown) => {
          this.logger.error({ err, msg: 'Falló la vuelta del barrido demo' });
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
        msg: 'Redis no respondió, el barrido demo sigue sin lock',
      });
    }

    let expired = 0;
    let batchSize: number;
    const eventIds = new Set<string>();
    const deferredIds: string[] = [];
    const ttlMinutes = this.config.GUEST_PURCHASE_TTL_MIN;

    try {
      do {
        const batch = await this.db.transaction().execute((trx) =>
          trx
            .selectFrom('reservations')
            .select(['id', 'event_id'])
            .where('status', '=', 'CONFIRMED')
            .where('buyer_type', '=', 'guest')
            .where(
              'confirmed_at',
              '<=',
              sql<Date>`now() - ${ttlMinutes}::int * interval '1 minute'`,
            )
            .$if(deferredIds.length > 0, (query) =>
              query.where('id', '<>', sql<string>`all(${deferredIds}::uuid[])`),
            )
            .orderBy('confirmed_at')
            .limit(BATCH_SIZE)
            .forUpdate()
            .skipLocked()
            .execute(),
        );
        batchSize = batch.length;

        for (const { id } of batch) {
          try {
            const eventId = await this.expireOne(id, ttlMinutes);
            if (eventId !== undefined) {
              expired += 1;
              eventIds.add(eventId);
              continue;
            }
          } catch (err) {
            this.logger.error({
              err,
              reservationId: id,
              msg: 'Falló el vencimiento demo de la reserva',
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

  private async expireOne(
    id: string,
    ttlMinutes: number,
  ): Promise<string | undefined> {
    const result = await this.db.transaction().execute(async (trx) => {
      const reservation = await trx
        .selectFrom('reservations')
        .select([
          'event_id',
          'status',
          'buyer_type',
          'correlation_id',
          'user_id',
          sql<boolean>`confirmed_at <= now() - ${ttlMinutes}::int * interval '1 minute'`.as(
            'stillDue',
          ),
        ])
        .where('id', '=', id)
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();

      if (
        !reservation ||
        reservation.status !== 'CONFIRMED' ||
        reservation.buyer_type !== 'guest' ||
        !reservation.stillDue
      ) {
        this.logger.debug({
          reservationId: id,
          msg: 'La reserva ya no se puede vencer como demo',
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
      await trx
        .updateTable('reservations')
        .set({ status: 'DEMO_EXPIRED' })
        .where('id', '=', id)
        .execute();
      const message = buildEnvelope({
        type: MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED,
        correlationId: reservation.correlation_id,
        payload: { reservationId: id, userId: reservation.user_id },
      });
      await writeOutbox(trx, message);
      return { eventId, message, userId: reservation.user_id };
    });
    if (result) {
      const { message, userId } = result;
      this.telemetry.trace({
        correlationId: message.correlationId,
        userId,
        step: 'reservas',
        status: 'failed',
        detail: 'Demo vencida: asientos liberados',
        reservationId: id,
      });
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
