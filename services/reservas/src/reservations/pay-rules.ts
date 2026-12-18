import type { ReservationStatus } from '@ticketera/contracts';

export function decidePay({
  status,
  expired,
  storedKey,
  receivedKey,
}: {
  status: ReservationStatus;
  expired: boolean;
  storedKey: string | null;
  receivedKey: string;
}): 'start' | 'expired' | 'same' | 'conflict' {
  if (status === 'HELD') return expired ? 'expired' : 'start';
  return storedKey === receivedKey ? 'same' : 'conflict';
}
