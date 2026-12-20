export function getPaymentKey(reservationId: string): string {
  const storageKey = `ticketera:pay-key:${reservationId}`;
  const saved = sessionStorage.getItem(storageKey);
  if (saved !== null) return saved;

  const key = crypto.randomUUID();
  sessionStorage.setItem(storageKey, key);
  return key;
}
