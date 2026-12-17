import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  DEMO_FAULT_HEADER,
  DemoFaultSchema,
  GatewayChargeRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  type GatewayChargeResponse,
} from '@ticketera/contracts';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { ChargesStore } from './charges.store';

@Controller('charges')
export class ChargesController {
  constructor(
    private readonly charges: ChargesStore,
    @InjectPinoLogger(ChargesController.name)
    private readonly logger: PinoLogger,
  ) {}

  @Post()
  charge(
    @Headers(IDEMPOTENCY_KEY_HEADER) keyHeader: unknown,
    @Headers(DEMO_FAULT_HEADER) faultHeader: unknown,
    @Body() body: unknown,
  ): GatewayChargeResponse {
    const key = IdempotencyKeySchema.safeParse(keyHeader);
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
    const fault = DemoFaultSchema.safeParse(faultHeader ?? 'none');
    if (!fault.success) {
      throw new BadRequestException(
        'El modo de falla de demostración no es válido.',
      );
    }

    const idempotencyKey = key.data;
    const existingCharge = this.charges.get(idempotencyKey);
    if (!existingCharge && fault.data === 'fail') {
      this.logger.warn(
        { idempotencyKey, result: 'rejected' },
        'Cobro rechazado',
      );
      throw new ServiceUnavailableException(
        'Falla simulada de la pasarela de pago.',
      );
    }

    const charge = existingCharge ?? this.charges.approve(idempotencyKey);
    const log = { idempotencyKey, result: charge.status };
    if (fault.data === 'slow') {
      this.logger.warn(log, 'Cobro aprobado en modo lento');
    } else {
      this.logger.info(log, 'Cobro aprobado');
    }
    return charge;
  }
}
