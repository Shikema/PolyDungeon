// engine/core/rng.ts
// Deterministic seeded PRNG (mulberry32). Required for reproducible simulation,
// replays, and Node-runnable tests without DOM.

export interface RNG {
  /** float in [0, 1) */
  next(): number;
  /** integer in [0, maxExclusive) */
  int(maxExclusive: number): number;
  /** float in [min, max) */
  range(min: number, max: number): number;
  /** current internal state (for serialization / replay) */
  getState(): number;
  /** restore internal state (for serialization / replay) */
  setState(state: number): void;
}

export function createRNG(seed: number): RNG {
  // Keep the signed 32-bit representation stable across getState/setState
  // round-trips; bitwise PRNG steps already use this representation.
  let s = seed | 0;

  const next = (): number => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    next,
    int: (maxExclusive: number) => Math.floor(next() * maxExclusive),
    range: (min: number, max: number) => min + next() * (max - min),
    getState: () => s,
    setState: (state: number) => {
      s = state | 0;
    },
  };
}
