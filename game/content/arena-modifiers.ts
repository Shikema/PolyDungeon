// game/content/arena-modifiers.ts
// Arena fight modifiers (Q7): the modifier is selected when a FieldSession is
// created (see game/field.ts), using a seeded RNG. Pure data — the session applies the selected
// modifier to the damage pipeline (element multipliers), the simulation
// (slippery floor inertia) and the boss controller (echo casts).

import type { Element } from '../../engine/core/types.js';
import type { RNG } from '../../engine/core/rng.js';

export interface ArenaModifierDef {
  id: string;
  label: string;
  /** HUD hint naming the active modifier. */
  hint: string;
  /** Per-element damage multipliers for ALL damage sources (absent = 1). */
  elementMultipliers?: Partial<Record<Element, number>>;
  /** Slippery floor: player movement runs on inertia (see simulation.ts). */
  slippery?: boolean;
  /** Echo: every 2nd successful main boss cast is duplicated (background slot). */
  echo?: boolean;
}

export const ARENA_MODIFIERS: ArenaModifierDef[] = [
  {
    id: 'elemental_surge',
    label: 'Elemental surge',
    hint: 'MODIFIER — Elemental surge: fire +25%, ice −25%',
    elementMultipliers: { fire: 1.25, ice: 0.75 },
  },
  {
    id: 'slippery_floor',
    label: 'Slippery floor',
    hint: 'MODIFIER — Slippery floor: momentum matters',
    slippery: true,
  },
  {
    id: 'echo',
    label: 'Echo',
    hint: 'MODIFIER — Echo: every 2nd cast repeats',
    echo: true,
  },
];

/**
 * Roll a modifier with the supplied seeded RNG: 25% none, otherwise one catalog entry.
 * The caller owns the RNG and seed, so this roll does not perturb the world RNG stream.
 */
export function rollArenaModifier(rng: RNG): ArenaModifierDef | null {
  const roll = rng.range(0, 1);
  if (roll < 0.25) return null;
  const idx = Math.min(ARENA_MODIFIERS.length - 1, Math.floor(((roll - 0.25) / 0.75) * ARENA_MODIFIERS.length));
  return ARENA_MODIFIERS[idx];
}
