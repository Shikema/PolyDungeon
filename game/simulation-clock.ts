// game/simulation-clock.ts
// Browser wall-clock to fixed-step simulation time conversion. Keeping this small
// pure helper makes slow motion testable without a DOM or a real animation frame.

/** Ignore invalid values rather than accidentally stopping or reversing the game. */
export function sanitizeTimeScale(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * Convert one animation-frame delta into simulation milliseconds.
 *
 * The existing 100 ms frame cap prevents a background tab from producing a large
 * catch-up burst. A scale below 1 genuinely advances less simulation time; it does
 * not merely change a label or the rendering rate.
 */
export function scaleElapsedTime(elapsedMs: number, timeScale: number): number {
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  return Math.min(100, elapsed) * sanitizeTimeScale(timeScale);
}
