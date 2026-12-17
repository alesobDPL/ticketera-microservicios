import { clientIp } from '../src/rate-limit/client-ip';

describe('clientIp', () => {
  const request = (forwarded?: string | string[]) => ({
    headers: { 'x-forwarded-for': forwarded },
    socket: { remoteAddress: '127.0.0.1' },
  });

  it('ignora la cabecera reenviada si el proxy no es de confianza', () => {
    expect(clientIp(request('1.2.3.4'), false)).toBe('127.0.0.1');
  });

  it('toma la última entrada no vacía si el proxy es de confianza', () => {
    expect(clientIp(request('9.9.9.9, 1.2.3.4'), true)).toBe('1.2.3.4');
    expect(clientIp(request(['9.9.9.9', '1.2.3.4, ']), true)).toBe('1.2.3.4');
  });

  it('usa el socket si la cabecera efectiva está vacía', () => {
    expect(clientIp(request(' , '), true)).toBe('127.0.0.1');
  });
});
