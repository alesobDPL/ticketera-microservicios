import { createHmac } from 'node:crypto';
import { clientKey } from '../src/rate-limit/client-key';

const config = {
  JWT_SECRET: 'clave-de-prueba-de-al-menos-32-caracteres',
  TRUST_PROXY: true,
};
const request = (forwarded?: string) => ({
  headers: { 'x-forwarded-for': forwarded },
  socket: { remoteAddress: '127.0.0.1' },
});

describe('clientKey', () => {
  it('es el HMAC-SHA256 de la IP con JWT_SECRET', () => {
    const expected = createHmac('sha256', config.JWT_SECRET)
      .update('client-ip:v1:192.0.2.10')
      .digest('hex');
    const key = clientKey(request('198.51.100.1, 192.0.2.10'), config);
    expect(key).toBe(expected);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('192.0.2.10');
  });

  it('cambia con la IP y con la clave', () => {
    const key = clientKey(request('192.0.2.10'), config);
    expect(clientKey(request('192.0.2.11'), config)).not.toBe(key);
    expect(
      clientKey(request('192.0.2.10'), {
        ...config,
        JWT_SECRET: 'otra-clave-de-prueba-de-al-menos-32-caracteres',
      }),
    ).not.toBe(key);
  });

  it('ignora la cabecera reenviada si el proxy no es de confianza', () => {
    const direct = { ...config, TRUST_PROXY: false };
    expect(clientKey(request('192.0.2.10'), direct)).toBe(
      clientKey(request(), direct),
    );
  });
});
