import { MESSAGE_TYPES } from '@ticketera/contracts';
import { decideResult } from '../src/payments/result-rules';

describe('Reglas del resultado del pago', () => {
  it.each([
    ['HELD', null, 'noop', 'noop'],
    ['PAYMENT_PENDING', null, 'confirm', 'cancel'],
    ['CONFIRMED', null, 'noop', 'noop'],
    ['CANCELLED', null, 'noop', 'noop'],
    ['DEMO_EXPIRED', null, 'noop', 'noop'],
    ['EXPIRED', null, 'refund', 'noop'],
    ['EXPIRED', 'requested', 'noop', 'noop'],
    ['EXPIRED', 'done', 'noop', 'noop'],
  ] as const)(
    'decide confirmar/cancelar/pedir el reembolso en %s con refundStatus %s',
    (status, refundStatus, approved, rejected) => {
      expect(
        decideResult({ status, refundStatus }, MESSAGE_TYPES.PAYMENT_APPROVED),
      ).toBe(approved);
      expect(
        decideResult({ status, refundStatus }, MESSAGE_TYPES.PAYMENT_REJECTED),
      ).toBe(rejected);
    },
  );

  it.each([
    ['HELD', null, 'noop'],
    ['PAYMENT_PENDING', null, 'noop'],
    ['CONFIRMED', null, 'noop'],
    ['CANCELLED', null, 'noop'],
    ['DEMO_EXPIRED', null, 'noop'],
    ['EXPIRED', null, 'refund_done'],
    ['EXPIRED', 'requested', 'refund_done'],
    ['EXPIRED', 'done', 'refund_done'],
  ] as const)(
    'decide payment.refunded en %s con refundStatus %s',
    (status, refundStatus, expected) => {
      expect(
        decideResult({ status, refundStatus }, MESSAGE_TYPES.PAYMENT_REFUNDED),
      ).toBe(expected);
    },
  );
});
