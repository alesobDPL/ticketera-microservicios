import {
  MESSAGE_TYPES,
  type RefundStatus,
  type ReservationStatus,
} from '@ticketera/contracts';

export type PaymentResultType =
  | typeof MESSAGE_TYPES.PAYMENT_APPROVED
  | typeof MESSAGE_TYPES.PAYMENT_REJECTED
  | typeof MESSAGE_TYPES.PAYMENT_REFUNDED;

export type PaymentResultDecision =
  | 'confirm'
  | 'cancel'
  | 'refund'
  | 'refund_done'
  | 'noop';

export function decideResult(
  reservation: { status: ReservationStatus; refundStatus: RefundStatus | null },
  messageType: PaymentResultType,
): PaymentResultDecision {
  const { status, refundStatus } = reservation;

  if (messageType === MESSAGE_TYPES.PAYMENT_REFUNDED) {
    return status === 'EXPIRED' ? 'refund_done' : 'noop';
  }
  if (status === 'PAYMENT_PENDING') {
    return messageType === MESSAGE_TYPES.PAYMENT_APPROVED
      ? 'confirm'
      : 'cancel';
  }
  if (status === 'EXPIRED' && messageType === MESSAGE_TYPES.PAYMENT_APPROVED) {
    return refundStatus === null ? 'refund' : 'noop';
  }
  return 'noop';
}
