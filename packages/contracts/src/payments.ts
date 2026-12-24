import { z } from 'zod';

export const DEMO_FAULT_HEADER = 'x-demo-fault';

export const GatewayChargeRequestSchema = z.object({
  amountClp: z.int().nonnegative(),
});

export const GatewayChargeResponseSchema = z.object({
  providerChargeId: z.string().min(1),
  status: z.literal('approved'),
});

export const GatewayVoidResponseSchema = z.object({
  status: z.literal('voided'),
});

export const GatewayRefundResponseSchema = z.object({
  providerRefundId: z.uuid(),
  status: z.literal('refunded'),
});

export type GatewayChargeRequest = z.infer<typeof GatewayChargeRequestSchema>;
export type GatewayChargeResponse = z.infer<typeof GatewayChargeResponseSchema>;
