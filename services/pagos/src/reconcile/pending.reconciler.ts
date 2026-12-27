import type { OnModuleDestroy } from '@nestjs/common';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import {
  buildEnvelope,
  writeOutbox,
  type DemoTelemetry,
} from '@ticketera/messaging';
import type { Logger } from 'pino';
import type { ChargeExecutor } from '../charges/charge.executor';
import type { ChargesRepository } from '../charges/charges.repository';
import type { PagosDatabase } from '../db/database';
import type { RefundHandler } from '../refunds/refund.handler';
import type { RefundsRepository } from '../refunds/refunds.repository';

const BATCH_LIMIT = 50;

interface PendingReconcilerOptions {
  charges: ChargesRepository;
  refunds: RefundsRepository;
  executor: ChargeExecutor;
  refundHandler: RefundHandler;
  db: PagosDatabase;
  logger: Pick<Logger, 'info' | 'warn'>;
  intervalMs: number;
  staleAfterMs: number;
  telemetry?: Pick<DemoTelemetry, 'trace'>;
}

export class PendingReconciler implements OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private currentRun?: Promise<void>;

  constructor(private readonly options: PendingReconcilerOptions) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.currentRun) return;
      void this.runOnce().catch((err) =>
        this.options.logger.warn({ err }, 'Falló la vuelta del reconciliador'),
      );
    }, this.options.intervalMs);
  }

  async stop(): Promise<void> {
    // Quien inició la vuelta ya recibe su error, también durante el cierre.
    await this.currentRun?.catch(() => undefined);
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  runOnce(): Promise<void> {
    this.currentRun ??= this.reconcile().finally(() => {
      this.currentRun = undefined;
    });
    return this.currentRun;
  }

  private async reconcile(): Promise<void> {
    await this.reconcileCharges();
    await this.reconcileRefunds();
  }

  private async reconcileCharges(): Promise<void> {
    const { charges, executor, db, logger, staleAfterMs, telemetry } =
      this.options;
    const staleCharges = await charges.claimStale(staleAfterMs, BATCH_LIMIT);

    for (const charge of staleCharges) {
      try {
        const outcome = charge.status === 'REJECTED'
          ? await executor.voidAtGateway(charge, 'timeout', charge.correlation_id)
          : await executor.voidAndReject(charge, 'timeout', charge.correlation_id);

        if (outcome.kind === 'retry') {
          logger.warn(
            { chargeId: charge.id },
            'No se pudo anular el cobro colgado; se reintentará',
          );
          continue;
        }

        const { result } = outcome;
        if (result.status !== 'rejected' || !result.voided) continue;

        const closed = await db.transaction().execute(async (trx) => {
          const { result: definitive, closed } = await charges.finish(trx, {
            chargeId: charge.id,
            ...result,
          });
          // Los cobros ya cerrados solo necesitan registrar la anulación confirmada.
          if (definitive.status !== 'rejected' || !definitive.voided) {
            return false;
          }

          await writeOutbox(
            trx,
            buildEnvelope({
              correlationId: charge.correlation_id,
              causationId: charge.correlation_id,
              type: MESSAGE_TYPES.PAYMENT_REJECTED,
              payload: {
                reservationId: charge.reservation_id,
                chargeId: definitive.chargeId,
                reason: definitive.reason,
              },
            }),
          );
          return closed;
        });
        if (closed) {
          telemetry?.trace({
            step: 'pagos',
            status: 'failed',
            detail: 'Cobro anulado en la pasarela',
            userId: charge.user_id,
            reservationId: charge.reservation_id,
            correlationId: charge.correlation_id,
          });
        }
      } catch (err) {
        logger.warn({ err, chargeId: charge.id }, 'Falló la reconciliación del cobro');
      }
    }
  }

  private async reconcileRefunds(): Promise<void> {
    const { refunds, refundHandler, logger, staleAfterMs } = this.options;
    const staleRefunds = await refunds.findStale(staleAfterMs, BATCH_LIMIT);

    for (const refund of staleRefunds) {
      try {
        await refundHandler.resumeStale(refund);
      } catch (err) {
        logger.warn({ err, refundId: refund.id }, 'Falló la reconciliación del reembolso');
      }
    }
  }
}
