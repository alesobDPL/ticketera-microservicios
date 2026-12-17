import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  GatewayChargeResponseSchema,
  type GatewayChargeResponse,
  type IdempotencyKey,
} from '@ticketera/contracts';

@Injectable()
export class ChargesStore {
  private readonly charges = new Map<IdempotencyKey, GatewayChargeResponse>();

  get(key: IdempotencyKey): GatewayChargeResponse | undefined {
    return this.charges.get(key);
  }

  approve(key: IdempotencyKey): GatewayChargeResponse {
    const charge = GatewayChargeResponseSchema.parse({
      providerChargeId: randomUUID(),
      status: 'approved',
    });
    this.charges.set(key, charge);
    return charge;
  }

  count(): number {
    return this.charges.size;
  }
}
