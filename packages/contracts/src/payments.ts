import { z } from 'zod';

export const DEMO_FAULT_HEADER = 'x-demo-fault';

export const GatewayChargeRequestSchema = z.object({
  amountClp: z.int().nonnegative(),
});

export const GatewayChargeResponseSchema = z.object({
  providerChargeId: z.string().min(1),
  status: z.literal('approved'),
});

export type GatewayChargeRequest = z.infer<typeof GatewayChargeRequestSchema>;
export type GatewayChargeResponse = z.infer<typeof GatewayChargeResponseSchema>;
