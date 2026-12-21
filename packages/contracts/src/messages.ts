import { z } from 'zod';
import { EventSeedSchema } from './catalog';
import { envelopeSchema } from './envelope';
import { GatewayChargeResponseSchema } from './payments';
import {
  DemoFaultSchema,
  PaymentRejectionReasonSchema,
  ReservationSchema,
  ReservationStatusReasonSchema,
} from './reservations';

export const MESSAGE_TYPES = {
  PAYMENTS_CHARGE: 'payments.charge',
  PAYMENT_APPROVED: 'payment.approved',
  PAYMENT_REJECTED: 'payment.rejected',
  RESERVATION_CONFIRMED: 'reservation.confirmed',
  RESERVATION_CANCELLED: 'reservation.cancelled',
  RESERVATION_EXPIRED: 'reservation.expired',
  RESERVATION_DEMO_EXPIRED: 'reservation.demo_expired',
} as const;

export const PaymentsChargePayloadSchema = z.object({
  reservationId: z.uuid(),
  userId: z.uuid(),
  amount: z.int().nonnegative(),
  demoFault: DemoFaultSchema,
});

export const PaymentApprovedPayloadSchema = z.object({
  reservationId: z.uuid(),
  chargeId: z.uuid(),
  providerChargeId: GatewayChargeResponseSchema.shape.providerChargeId,
});

export const PaymentRejectedPayloadSchema = z.object({
  reservationId: z.uuid(),
  chargeId: z.uuid(),
  reason: PaymentRejectionReasonSchema,
});

export const ReservationConfirmedPayloadSchema = z.object({
  reservationId: z.uuid(),
  buyer: z.object({ name: z.string(), email: z.email() }),
  event: EventSeedSchema.pick({ id: true, name: true, startsAt: true }),
  seats: ReservationSchema.shape.seats,
  totalClp: ReservationSchema.shape.totalClp,
  confirmedAt: z.iso.datetime({ offset: true }),
});

export const ReservationCancelledPayloadSchema = z.object({
  reservationId: z.uuid(),
  eventId: z.uuid(),
  reason: ReservationStatusReasonSchema,
});

export const ReservationExpiredPayloadSchema = ReservationCancelledPayloadSchema;

export const ReservationDemoExpiredPayloadSchema = z.object({ reservationId: z.uuid() });

export const PaymentsChargeSchema = envelopeSchema(
  MESSAGE_TYPES.PAYMENTS_CHARGE,
  PaymentsChargePayloadSchema,
);
export const PaymentApprovedSchema = envelopeSchema(
  MESSAGE_TYPES.PAYMENT_APPROVED,
  PaymentApprovedPayloadSchema,
);
export const PaymentRejectedSchema = envelopeSchema(
  MESSAGE_TYPES.PAYMENT_REJECTED,
  PaymentRejectedPayloadSchema,
);
export const ReservationConfirmedSchema = envelopeSchema(
  MESSAGE_TYPES.RESERVATION_CONFIRMED,
  ReservationConfirmedPayloadSchema,
);
export const ReservationCancelledSchema = envelopeSchema(
  MESSAGE_TYPES.RESERVATION_CANCELLED,
  ReservationCancelledPayloadSchema,
);
export const ReservationExpiredSchema = envelopeSchema(
  MESSAGE_TYPES.RESERVATION_EXPIRED,
  ReservationExpiredPayloadSchema,
);
export const ReservationDemoExpiredSchema = envelopeSchema(
  MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED,
  ReservationDemoExpiredPayloadSchema,
);

export const MessageSchemas = {
  [MESSAGE_TYPES.PAYMENTS_CHARGE]: PaymentsChargeSchema,
  [MESSAGE_TYPES.PAYMENT_APPROVED]: PaymentApprovedSchema,
  [MESSAGE_TYPES.PAYMENT_REJECTED]: PaymentRejectedSchema,
  [MESSAGE_TYPES.RESERVATION_CONFIRMED]: ReservationConfirmedSchema,
  [MESSAGE_TYPES.RESERVATION_CANCELLED]: ReservationCancelledSchema,
  [MESSAGE_TYPES.RESERVATION_EXPIRED]: ReservationExpiredSchema,
  [MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED]: ReservationDemoExpiredSchema,
} as const;

export type MessageType = keyof typeof MessageSchemas;
export type F3Message<TType extends MessageType = MessageType> = z.infer<
  (typeof MessageSchemas)[TType]
>;
