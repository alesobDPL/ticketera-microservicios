import { createHmac } from 'node:crypto';
import { TicketCodeSchema, TicketQrPayloadSchema } from '@ticketera/contracts';
import { readableCode, signTicket, verifyTicketPayload } from '../src/tickets/ticket-code';

const secret = 's'.repeat(32);
const ticketId = '00000000-0000-4000-8000-000000000001';

describe('código de entrada', () => {
  it('firma el prefijo y el id con HMAC-SHA256 sin relleno', () => {
    const { signature, qrPayload } = signTicket(secret, ticketId);
    const expected = createHmac('sha256', secret).update(`TKT1.${ticketId}`).digest('base64url');

    expect(signature).toHaveLength(43);
    expect(signature).toBe(expected);
    expect(qrPayload).toBe(`TKT1.${ticketId}.${signature}`);
    expect(TicketQrPayloadSchema.safeParse(qrPayload).success).toBe(true);
    expect(verifyTicketPayload(secret, qrPayload)).toEqual({ ticketId });
  });

  it('rechaza cambios en la firma, el id o el secreto', () => {
    const { signature, qrPayload } = signTicket(secret, ticketId);
    const changed = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    const anotherId = '00000000-0000-4000-8000-000000000002';

    expect(verifyTicketPayload(secret, `TKT1.${ticketId}.${changed}`)).toBeNull();
    expect(verifyTicketPayload(secret, `TKT1.${anotherId}.${signature}`)).toBeNull();
    expect(verifyTicketPayload('t'.repeat(32), qrPayload)).toBeNull();
  });

  it('rechaza formatos y longitudes incorrectos sin lanzar', () => {
    const { signature, qrPayload } = signTicket(secret, ticketId);
    const malformed = [
      '',
      'TKT1.x.y',
      `TKT2.${ticketId}.${signature}`,
      `TKT1.invalid.${signature}`,
      `TKT1.${ticketId}.${signature.slice(1)}`,
      `${qrPayload}=`,
      `${qrPayload}\n`,
      `${qrPayload}.extra`,
      `TKT1.${ticketId}.+${signature.slice(1)}`,
    ];

    for (const payload of malformed) {
      expect(verifyTicketPayload(secret, payload)).toBeNull();
    }
  });

  it('muestra los ocho primeros hexadecimales en mayúsculas', () => {
    expect(readableCode(ticketId)).toBe('TK-00000000');
    const code = readableCode('3f9a0c1b-0000-4000-8000-000000000001');
    expect(code).toBe('TK-3F9A0C1B');
    expect(TicketCodeSchema.safeParse(code).success).toBe(true);
  });
});
