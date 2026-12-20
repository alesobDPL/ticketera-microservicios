import { MESSAGE_TYPES } from '@ticketera/contracts';
import { decideResult } from '../src/payments/result-rules';

describe('Reglas del resultado del pago', () => {
  it.each([
    ['HELD', 'noop', 'noop'],
    ['PAYMENT_PENDING', 'confirm', 'cancel'],
    ['CONFIRMED', 'noop', 'noop'],
    ['CANCELLED', 'noop', 'noop'],
    ['EXPIRED', 'late_approval', 'noop'],
    ['DEMO_EXPIRED', 'noop', 'noop'],
  ] as const)(
    'decide los dos resultados en %s',
    (status, approved, rejected) => {
      expect(decideResult(status, MESSAGE_TYPES.PAYMENT_APPROVED)).toBe(
        approved,
      );
      expect(decideResult(status, MESSAGE_TYPES.PAYMENT_REJECTED)).toBe(
        rejected,
      );
    },
  );
});
