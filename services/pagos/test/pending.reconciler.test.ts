import type { ChargeExecutor } from '../src/charges/charge.executor';
import type { ChargesRepository } from '../src/charges/charges.repository';
import type { PagosDatabase } from '../src/db/database';
import { PendingReconciler } from '../src/reconcile/pending.reconciler';
import type { RefundHandler } from '../src/refunds/refund.handler';
import type { RefundsRepository } from '../src/refunds/refunds.repository';

jest.mock('@ticketera/messaging', () => ({
  buildEnvelope: jest.fn(),
  writeOutbox: jest.fn(),
}));

function setup() {
  const charges = { claimStale: jest.fn().mockResolvedValue([]) };
  const refunds = { findStale: jest.fn().mockResolvedValue([]) };
  const executor = { voidAndReject: jest.fn() };
  const refundHandler = { resumeStale: jest.fn() };
  const logger = { info: jest.fn(), warn: jest.fn() };
  const reconciler = new PendingReconciler({
    charges: charges as unknown as ChargesRepository,
    refunds: refunds as unknown as RefundsRepository,
    executor: executor as unknown as ChargeExecutor,
    refundHandler: refundHandler as unknown as RefundHandler,
    db: {} as PagosDatabase,
    logger,
    intervalMs: 10,
    staleAfterMs: 100,
  });
  return { reconciler, charges, refunds, executor, refundHandler, logger };
}

it('comparte la vuelta en curso y espera su fin al detenerse', async () => {
  const { reconciler, charges, refunds } = setup();
  let release!: () => void;
  charges.claimStale.mockReturnValue(
    new Promise((resolve) => {
      release = () => resolve([]);
    }),
  );
  const first = reconciler.runOnce();
  const second = reconciler.runOnce();
  let stopped = false;
  const stopping = Promise.resolve(reconciler.stop()).then(() => {
    stopped = true;
  });

  await Promise.resolve();
  const stoppedBeforeRelease = stopped;
  release();
  await Promise.all([first, second, stopping]);

  expect(charges.claimStale).toHaveBeenCalledTimes(1);
  expect(refunds.findStale).toHaveBeenCalledTimes(1);
  expect(stoppedBeforeRelease).toBe(false);
  expect(stopped).toBe(true);

  await reconciler.runOnce();
  expect(charges.claimStale).toHaveBeenCalledTimes(2);
  expect(refunds.findStale).toHaveBeenCalledTimes(2);
});

it('continúa con los demás cobros y reembolsos tras errores individuales', async () => {
  const { reconciler, charges, refunds, executor, refundHandler, logger } =
    setup();
  const failedCharge = {
    id: 'c1',
    correlation_id: 'correlation-1',
    status: 'PENDING',
  };
  const nextCharge = {
    id: 'c2',
    correlation_id: 'correlation-2',
    status: 'PENDING',
  };
  const failedRefund = { id: 'r1' };
  const nextRefund = { id: 'r2' };
  const chargeError = new Error('Falló el cobro');
  const refundError = new Error('Falló el reembolso');
  charges.claimStale.mockResolvedValue([failedCharge, nextCharge]);
  refunds.findStale.mockResolvedValue([failedRefund, nextRefund]);
  executor.voidAndReject
    .mockRejectedValueOnce(chargeError)
    .mockResolvedValueOnce({ kind: 'retry', lastError: 'void_failed' });
  refundHandler.resumeStale
    .mockRejectedValueOnce(refundError)
    .mockResolvedValueOnce(undefined);

  await reconciler.runOnce();

  expect(executor.voidAndReject).toHaveBeenNthCalledWith(
    2,
    nextCharge,
    'timeout',
    'correlation-2',
  );
  expect(refundHandler.resumeStale).toHaveBeenNthCalledWith(2, nextRefund);
  expect(logger.warn).toHaveBeenCalledWith(
    { err: chargeError, chargeId: failedCharge.id },
    expect.any(String),
  );
  expect(logger.warn).toHaveBeenCalledWith(
    { err: refundError, refundId: failedRefund.id },
    expect.any(String),
  );
});
