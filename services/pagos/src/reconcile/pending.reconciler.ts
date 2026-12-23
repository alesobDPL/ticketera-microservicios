import { MESSAGE_TYPES } from '@ticketera/contracts';
import { buildEnvelope, writeOutbox } from '@ticketera/messaging';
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
}

export class PendingReconciler {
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

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async runOnce(): Promise<void> {
    await this.reconcileCharges();
    await this.reconcileRefunds();
  }

  private async reconcileCharges(): Promise<void> {
    const { charges, executor, db, logger, staleAfterMs } = this.options;
    const staleCharges = await charges.claimStale(staleAfterMs, BATCH_LIMIT);

    for (const charge of staleCharges) {
      const outcome = await executor.voidAndReject(
        charge,
        'timeout',
        charge.correlation_id,
      );

      if (outcome.kind === 'retry') {
        logger.warn(
          { chargeId: charge.id },
          'No se pudo anular el cobro colgado; se reintentará',
        );
        continue;
      }

      const { result } = outcome;
      if (result.status !== 'rejected') {
        // voidAndReject siempre anula; nunca debería devolver una aprobación.
        logger.warn(
          { chargeId: charge.id },
          'voidAndReject devolvió un resultado inesperado',
        );
        continue;
      }

      await db.transaction().execute(async (trx) => {
        const definitive = await charges.finish(trx, {
          chargeId: charge.id,
          ...result,
        });
        if (definitive.status !== 'rejected') {
          throw new Error(
            'Resultado inesperado: un cobro anulado terminó aprobado',
          );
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
      });
    }
  }

  private async reconcileRefunds(): Promise<void> {
    const { refunds, refundHandler, staleAfterMs } = this.options;
    const staleRefunds = await refunds.findStale(staleAfterMs, BATCH_LIMIT);

    for (const refund of staleRefunds) {
      await refundHandler.resumeStale(refund);
    }
  }
}
