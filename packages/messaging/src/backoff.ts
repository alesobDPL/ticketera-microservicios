export function reconnectDelaySeconds(attempt: number): number {
  return Math.min(2 ** attempt, 30);
}
