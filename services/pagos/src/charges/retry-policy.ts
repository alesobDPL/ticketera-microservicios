export const CHARGE_MAX_ATTEMPTS = 4;

export function retryDelayMs(
  retryIndex: 0 | 1 | 2,
  baseMs = 1000,
  random: () => number = Math.random,
): number {
  // Los factores en décimos mantienen exactos los extremos del jitter.
  return (baseMs * 2 ** retryIndex * (8 + 4 * random())) / 10;
}
