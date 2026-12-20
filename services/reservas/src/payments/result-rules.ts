import { MESSAGE_TYPES, type ReservationStatus } from '@ticketera/contracts';

export type PaymentResultType =
  typeof MESSAGE_TYPES.PAYMENT_APPROVED | typeof MESSAGE_TYPES.PAYMENT_REJECTED;

export function decideResult(
  status: ReservationStatus,
  messageType: PaymentResultType,
): 'confirm' | 'cancel' | 'late_approval' | 'noop' {
  if (status === 'PAYMENT_PENDING') {
    return messageType === MESSAGE_TYPES.PAYMENT_APPROVED
      ? 'confirm'
      : 'cancel';
  }
  if (status === 'EXPIRED' && messageType === MESSAGE_TYPES.PAYMENT_APPROVED) {
    return 'late_approval';
  }
  return 'noop';
}
