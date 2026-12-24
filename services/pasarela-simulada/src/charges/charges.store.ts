import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  GatewayChargeResponseSchema,
  GatewayRefundResponseSchema,
  GatewayVoidResponseSchema,
  type GatewayChargeResponse,
  type IdempotencyKey,
} from '@ticketera/contracts';

type RefundResponse = ReturnType<typeof GatewayRefundResponseSchema.parse>;
type ChargeRecord =
  | { status: 'approved'; charge: GatewayChargeResponse }
  | { status: 'voided'; charge?: GatewayChargeResponse }
  | {
      status: 'refunded';
      charge: GatewayChargeResponse;
      refund: RefundResponse;
    };

@Injectable()
export class ChargesStore {
  private readonly charges = new Map<IdempotencyKey, ChargeRecord>();
  private readonly attemptsByKey = new Map<IdempotencyKey, number>();
  private requests = 0;

  registerRequest(key?: IdempotencyKey): void {
    this.requests += 1;
    if (key !== undefined) {
      this.attemptsByKey.set(key, this.attempts(key) + 1);
    }
  }

  get(key: IdempotencyKey): GatewayChargeResponse | undefined {
    return this.getApprovedCharge(key);
  }

  private getApprovedCharge(
    key: IdempotencyKey,
  ): GatewayChargeResponse | undefined {
    const record = this.charges.get(key);
    if (record && record.status !== 'approved') {
      throw new ConflictException(
        'La clave de cobro fue anulada o reembolsada.',
      );
    }
    return record?.charge;
  }

  approve(key: IdempotencyKey): GatewayChargeResponse {
    const existingCharge = this.getApprovedCharge(key);
    if (existingCharge) {
      return existingCharge;
    }
    const charge = GatewayChargeResponseSchema.parse({
      providerChargeId: randomUUID(),
      status: 'approved',
    });
    this.charges.set(key, { status: 'approved', charge });
    return charge;
  }

  void(key: IdempotencyKey) {
    const record = this.charges.get(key);
    if (record?.status === 'refunded') {
      throw new ConflictException('El cobro ya fue reembolsado.');
    }
    this.charges.set(key, { ...record, status: 'voided' });
    return GatewayVoidResponseSchema.parse({ status: 'voided' });
  }

  refund(key: IdempotencyKey): RefundResponse {
    const record = this.charges.get(key);
    if (!record) {
      throw new NotFoundException('No existe un cobro con esa clave.');
    }
    if (record.status === 'voided') {
      throw new ConflictException('El cobro fue anulado.');
    }
    if (record.status === 'refunded') {
      return record.refund;
    }
    const refund = GatewayRefundResponseSchema.parse({
      providerRefundId: randomUUID(),
      status: 'refunded',
    });
    this.charges.set(key, {
      status: 'refunded',
      charge: record.charge,
      refund,
    });
    return refund;
  }

  count(): number {
    return [...this.charges.values()].filter(
      (record) => record.status !== 'voided',
    ).length;
  }

  refundCount(): number {
    return [...this.charges.values()].filter(
      (record) => record.status === 'refunded',
    ).length;
  }

  requestCount(): number {
    return this.requests;
  }

  attempts(key: IdempotencyKey): number {
    return this.attemptsByKey.get(key) ?? 0;
  }
}
