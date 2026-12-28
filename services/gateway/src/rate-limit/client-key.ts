import { createHmac } from 'node:crypto';
import type { GatewayConfig } from '../config';
import { clientIp } from './client-ip';

/**
 * Huella de la IP del visitante. Lleva clave porque las IPv4 se pueden probar
 * todas: con un hash sin clave se recuperaría la IP.
 */
export function clientKey(
  request: Parameters<typeof clientIp>[0],
  config: Pick<GatewayConfig, 'JWT_SECRET' | 'TRUST_PROXY'>,
): string {
  return createHmac('sha256', config.JWT_SECRET)
    .update(`client-ip:v1:${clientIp(request, config.TRUST_PROXY)}`)
    .digest('hex');
}
