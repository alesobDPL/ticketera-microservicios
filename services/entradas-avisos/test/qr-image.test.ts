import { qrDataUrl, qrPng } from '../src/tickets/qr-image';
import { signTicket } from '../src/tickets/ticket-code';

const { qrPayload } = signTicket('s'.repeat(32), '00000000-0000-4000-8000-000000000001');

describe('imagen del QR', () => {
  it('genera un PNG de 256 por 256 píxeles', async () => {
    const png = await qrPng(qrPayload);

    expect(Buffer.isBuffer(png)).toBe(true);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(256);
    expect(png.readUInt32BE(20)).toBe(256);
  });

  it('devuelve la misma imagen para la vista web como data URL', async () => {
    const url = await qrDataUrl(qrPayload);
    const prefix = 'data:image/png;base64,';

    expect(url.startsWith(prefix)).toBe(true);
    expect(Buffer.from(url.slice(prefix.length), 'base64')).toEqual(await qrPng(qrPayload));
  });
});
