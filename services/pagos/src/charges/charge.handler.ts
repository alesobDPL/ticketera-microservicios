import {
  MESSAGE_TYPES,
  PaymentsChargeSchema,
  type F3Message,
} from '@ticketera/contracts';
import {
  buildEnvelope,
  writeOutbox,
  type AfterCommit,
  type DemoTelemetry,
  type TraceInput,
} from '@ticketera/messaging';
import type { Transaction } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../db/database';
import { ChargeExecutor } from './charge.executor';
import { CHARGE_MAX_ATTEMPTS } from './retry-policy';
import {
  ChargesRepository,
  finalResult,
  type ChargeResult,
} from './charges.repository';

type TraceIdentity = Pick<
  TraceInput,
  'userId' | 'reservationId' | 'correlationId'
>;

/** Lo que `begin` entrega a `finish`, con los datos para la traza final. */
type ExecutedChargeResult = ChargeResult & {
  trace?: TraceIdentity & { attempt?: number };
};

export class ChargeHandler {
  constructor(
    private readonly charges: ChargesRepository,
    private readonly executor: ChargeExecutor,
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly telemetry?: Pick<DemoTelemetry, 'trace'>,
  ) {}

  private context(command: F3Message<'payments.charge'>, chargeId: string) {
    return {
      correlationId: command.correlationId,
      messageId: command.messageId,
      reservationId: command.payload.reservationId,
      chargeId,
      type: command.type,
    };
  }

  async begin(
    envelope: F3Message,
  ): Promise<{ done: ExecutedChargeResult } | { retry: string }> {
    const command = PaymentsChargeSchema.parse(envelope);
    const charge = await this.charges.findOrCreate(command);
    const existing = finalResult(charge);
    if (existing) return { done: existing };

    const context = this.context(command, charge.id);
    this.logger.info(context, 'Cobro iniciado');
    const identity: TraceIdentity = {
      userId: charge.user_id,
      reservationId: charge.reservation_id,
      correlationId: charge.correlation_id,
    };
    // Una reentrega de un cobro ya intentado o anulado no lo vuelve a anunciar.
    if (charge.attempts === 0 && charge.void_requested_at === null) {
      this.telemetry?.trace({
        ...identity,
        step: 'pagos',
        status: 'started',
        detail: 'Cobro iniciado',
      });
    }
    // findOrCreate ya terminó su transacción antes de efectuar el pedido HTTP.
    const outcome = await this.executor.execute(charge, command);
    if (outcome.kind === 'retry') return { retry: outcome.lastError };
    return {
      done: {
        chargeId: charge.id,
        ...outcome.result,
        trace: { ...identity, attempt: outcome.attempt },
      },
    };
  }

  async finish(
    trx: Transaction<Database>,
    envelope: F3Message,
    result: ExecutedChargeResult,
  ): Promise<AfterCommit | void> {
    const command = PaymentsChargeSchema.parse(envelope);
    const { result: definitive, closed } = await this.charges.finish(
      trx,
      result,
    );
    if (result.status === 'approved' && definitive.status !== 'approved') {
      this.logger.warn(
        this.context(command, definitive.chargeId),
        'Aprobación descartada: el cobro ya se anuló',
      );
    }
    const context = {
      correlationId: command.correlationId,
      causationId: command.messageId,
    };
    const payload = {
      reservationId: command.payload.reservationId,
      chargeId: definitive.chargeId,
    };
    if (definitive.status === 'approved') {
      await writeOutbox(
        trx,
        buildEnvelope({
          ...context,
          type: MESSAGE_TYPES.PAYMENT_APPROVED,
          payload: {
            ...payload,
            providerChargeId: definitive.providerChargeId,
          },
        }),
      );
    } else {
      await writeOutbox(
        trx,
        buildEnvelope({
          ...context,
          type: MESSAGE_TYPES.PAYMENT_REJECTED,
          payload: { ...payload, reason: definitive.reason },
        }),
      );
    }
    this.logger.info(
      this.context(command, definitive.chargeId),
      `Resultado del cobro: ${definitive.status}`,
    );

    const { trace } = result;
    if (!closed || !trace) return;
    // Solo quien cerró el cobro anuncia el final, y después del commit.
    return async () => this.traceFinal(definitive, trace);
  }

  private traceFinal(
    result: ChargeResult,
    { attempt, ...identity }: TraceIdentity & { attempt?: number },
  ): void {
    let detail: string;
    if (result.status === 'approved') {
      detail = `Intento ${attempt} de ${CHARGE_MAX_ATTEMPTS}: aprobado`;
    } else if (result.voided) {
      detail = 'Cobro anulado en la pasarela';
    } else if (result.reason === 'circuit_open') {
      detail = 'Circuito abierto: no se llamó a la pasarela';
    } else {
      detail = `Cobro rechazado: ${result.reason}`;
    }
    this.telemetry?.trace({
      ...identity,
      step: 'pagos',
      status: result.status === 'approved' ? 'ok' : 'failed',
      detail,
    });
  }
}
