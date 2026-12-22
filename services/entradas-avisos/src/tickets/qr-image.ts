import { toBuffer, toDataURL } from 'qrcode';

const options = {
  errorCorrectionLevel: 'M',
  margin: 2,
  width: 256,
} as const;

export function qrDataUrl(qrPayload: string): Promise<string> {
  return toDataURL(qrPayload, { ...options, type: 'image/png' });
}

export function qrPng(qrPayload: string): Promise<Buffer> {
  return toBuffer(qrPayload, { ...options, type: 'png' });
}
