/**
 * Shifted Poisson-like random delay to simulate organic human reaction time.
 * Scales smoothly to the creator's configured `[minSeconds, maxSeconds]` range
 * so narrow windows (e.g. 5–60s) and wide windows (e.g. 60–300s) both produce
 * realistic variance without heavy clamping at the ceiling.
 */
export function getHumanizedDelayMs(
  minSeconds = 25,
  maxSeconds = 120
): number {
  const safeMin = Math.max(0, Number.isFinite(minSeconds) ? minSeconds : 25);
  const safeMax = Math.max(safeMin, Number.isFinite(maxSeconds) ? maxSeconds : 120);
  if (safeMax === safeMin) {
    return Math.round(safeMin * 1000);
  }
  const span = safeMax - safeMin;
  const meanOffset = span * 0.35;
  const u = Math.min(Math.random(), 0.9999999);
  const raw = safeMin + -meanOffset * Math.log(1 - u);
  const clamped = Math.max(safeMin, Math.min(safeMax, raw));
  return Math.round(clamped * 1000);
}

/**
 * Whole-second humanized delay for non-blocking QStash `notBefore` scheduling.
 */
export function getHumanizedDelaySeconds(
  minSeconds = 25,
  maxSeconds = 120
): number {
  const safeMin = Math.max(0, Number.isFinite(minSeconds) ? minSeconds : 25);
  const safeMax = Math.max(safeMin, Number.isFinite(maxSeconds) ? maxSeconds : 120);
  const sec = Math.round(getHumanizedDelayMs(safeMin, safeMax) / 1000);
  return Math.max(Math.round(safeMin), Math.min(Math.round(safeMax), sec));
}

/**
 * Sleep for a humanized delay. Use before posting each reply.
 */
export function humanizedSleep(minSeconds = 25, maxSeconds = 120): Promise<void> {
  const delayMs = getHumanizedDelayMs(minSeconds, maxSeconds);
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}
