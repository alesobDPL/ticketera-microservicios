import type { ServerResponse } from 'node:http';
import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  DEMO_FAULT_HEADER,
  DemoFaultSchema,
  GatewayChargeRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
} from '@ticketera/contracts';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { readConfig } from '../config';
import { ChargesStore } from './charges.store';

@Controller('charges')
export class ChargesController {
  private readonly config = readConfig();

  constructor(
    private readonly charges: ChargesStore,
    @InjectPinoLogger(ChargesController.name)
    private readonly logger: PinoLogger,
  ) {}

  @Post()
  async charge(
    @Headers(IDEMPOTENCY_KEY_HEADER) keyHeader: unknown,
    @Headers(DEMO_FAULT_HEADER) faultHeader: unknown,
    @Body() body: unknown,
    @Res() response: ServerResponse,
  ): Promise<void> {
    const key = IdempotencyKeySchema.safeParse(keyHeader);
    this.charges.registerRequest(key.success ? key.data : undefined);
    if (!key.success) {
      throw new BadRequestException(
        'La clave de idempotencia debe ser un UUID.',
      );
    }
    if (!GatewayChargeRequestSchema.safeParse(body).success) {
      throw new BadRequestException(
        'El monto del cobro debe ser un entero no negativo.',
      );
    }
    const idempotencyKey = key.data;
    const existingCharge = this.charges.get(idempotencyKey);
    const fault = DemoFaultSchema.safeParse(faultHeader ?? 'none');
    if (!fault.success) {
      throw new BadRequestException(
        'El modo de falla de demostración no es válido.',
      );
    }

    if (!existingCharge && fault.data === 'fail') {
      this.logger.warn(
        { idempotencyKey, result: 'rejected' },
        'Cobro rechazado',
      );
      throw new ServiceUnavailableException(
        'Falla simulada de la pasarela de pago.',
      );
    }

    const slow = !existingCharge && fault.data === 'slow';
    const longWait =
      slow &&
      this.charges.attempts(idempotencyKey) <=
        this.config.SLOW_FAILING_ATTEMPTS;
    if (slow) {
      const delay = longWait
        ? this.config.SLOW_ATTEMPT_DELAY_MS
        : this.config.SLOW_APPROVE_DELAY_MS;
      if (!(await this.waitForClient(response, delay))) {
        this.logger.warn(
          { idempotencyKey },
          'Cobro descartado: el cliente cortó',
        );
        return;
      }
    }

    const charge = existingCharge ?? this.charges.approve(idempotencyKey);
    const log = { idempotencyKey, result: charge.status };
    if (longWait || (existingCharge && fault.data === 'slow')) {
      this.logger.warn(log, 'Cobro aprobado en modo lento');
    } else {
      this.logger.info(log, 'Cobro aprobado');
    }
    response.statusCode = 201;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify(charge));
  }

  @Post(':key/void')
  @HttpCode(200)
  void(@Param('key') keyParam: string) {
    return this.charges.void(this.parseKey(keyParam));
  }

  @Post(':key/refund')
  @HttpCode(200)
  refund(@Param('key') keyParam: string) {
    return this.charges.refund(this.parseKey(keyParam));
  }

  private parseKey(key: unknown): string {
    const parsed = IdempotencyKeySchema.safeParse(key);
    if (!parsed.success) {
      throw new BadRequestException(
        'La clave de idempotencia debe ser un UUID.',
      );
    }
    return parsed.data;
  }

  private waitForClient(
    response: ServerResponse,
    delay: number,
  ): Promise<boolean> {
    if (response.destroyed) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const onClose = () => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        response.off('close', onClose);
        resolve(!response.destroyed);
      }, delay);
      response.once('close', onClose);
    });
  }
}
