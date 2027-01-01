// Hero progression contracts and release pacing rules.
//
// This module is deliberately DOM-free. It contains serializable state contracts and
// deterministic schedule math; actor/session mutation lives in engine/sim/hero-progression.

import type { HeroClassId } from './hero_abilities.js';

/**
 * PROVISIONAL playtest limits and schedule; they are explicit design inputs, not
 * final balance approval. Runtime behavior remains deterministic and testable.
 */
export const HERO_MAX_LEVEL = 30;
export const HERO_ASCENSION_LEVEL = 30;

export const HERO_STAT_IDS = ['attack', 'defense', 'speed'] as const;
export type HeroStatId = (typeof HERO_STAT_IDS)[number];

/** The manual choices are global hero-level milestones, not ability levels. */
export const HERO_STAT_CHOICE_LEVELS = [16, 17, 18, 19, 21, 22, 23, 24, 25, 26, 27, 28, 29] as const;

export type HeroProgressionSlot = 'passive' | 'first' | 'second' | 'ultimate';

/**
 * Hero-level thresholds for the four authored upgrade tiers.
 * A kit starts at level 1 when it is first selected; see kitStartLevel in the
 * serializable component. The schedule is intentionally not a flat/XP-preset curve.
 */
export const HERO_ABILITY_LEVEL_SCHEDULE: Readonly<Record<HeroProgressionSlot, readonly number[]>> = {
  passive: [1, 4, 8, 12],
  first: [2, 6, 9, 13],
  second: [3, 7, 11, 14],
  ultimate: [5, 10, 15, 20],
} as const;

export interface HeroStatChoice {
  level: number;
  stat: HeroStatId;
}

export interface HeroBaseStats {
  attack: number;
  defense: number;
  speed: number;
}

/**
 * Serializable player progression. `level` is the global hero level and `xp` is
 * total XP earned in the current run. `kitStartLevel` records where the current
 * subclass entered: a newly selected kit starts at kit level 1, then advances one
 * kit level for each subsequent global hero level. It is ignored while the hero is
 * playing the base class with no subclass. This implements current-only subclass
 * progression without silently restoring an old active kit.
 */
export interface HeroProgressionComponent {
  heroClass: HeroClassId;
  /** Absent while playing the base class; set only after an explicit subclass selection. */
  subclassId?: string;
  level: number;
  xp: number;
  kitStartLevel: number;
  /** Actual authored levels keyed by ability id; zero/missing means not owned yet. */
  abilityLevels: Record<string, number>;
  statChoices: HeroStatChoice[];
  pendingStatChoices: number[];
  /** Unmodified actor stats used to recompute choices after loading. */
  baseStats: HeroBaseStats;
  /** Ascension is class/kit-bound and only strengthens that kit while it is current. */
  ascensionKitId?: string;
}

export interface HeroXpGain {
  ok: boolean;
  reason?: string;
  amount: number;
  levelsGained: number;
  level: number;
  xp: number;
  pendingStatChoices: number[];
}

/** Approved provisional class-dependent increments for one chosen stat per level. */
export const HERO_CLASS_STAT_INCREMENTS: Readonly<Record<HeroClassId, Readonly<Record<HeroStatId, number>>>> = {
  warrior: { attack: 1, defense: 2, speed: 0.10 },
  rogue: { attack: 2, defense: 0.5, speed: 0.25 },
  mage: { attack: 2, defense: 1, speed: 0.10 },
  demonologist: { attack: 1.5, defense: 1.5, speed: 0.15 },
} as const;

export const HERO_XP_REWARDS = {
  ordinary: 1,
  minion: 1,
  elite: 5,
  boss: 20,
} as const;

function integer(value: number, name: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

/** XP required for the single transition L → L+1: L × (L+1) / 2. */
export function heroXpCost(level: number): number {
  integer(level, 'hero level', 1, HERO_MAX_LEVEL);
  return (level * (level + 1)) / 2;
}

/** Total XP required to reach `level`, starting from level 1 with zero XP. */
export function heroXpThreshold(level: number): number {
  integer(level, 'hero level', 1, HERO_MAX_LEVEL + 1);
  // Sum L=1..level-1 of L*(L+1)/2 = (level-1)*level*(level+1)/6.
  return ((level - 1) * level * (level + 1)) / 6;
}

/** Current kit level after a subclass was selected at kitStartLevel. */
export function heroKitLevel(state: Pick<HeroProgressionComponent, 'level' | 'kitStartLevel'>): number {
  return Math.max(1, state.level - state.kitStartLevel + 1);
}

/** Number of authored tiers unlocked at a kit level (0..4). */
export function heroAbilityTierAtLevel(slot: HeroProgressionSlot, kitLevel: number): number {
  integer(kitLevel, 'kit level', 1, HERO_MAX_LEVEL);
  return HERO_ABILITY_LEVEL_SCHEDULE[slot].filter((threshold) => threshold <= kitLevel).length;
}

/** Total XP is capped at the level-30 threshold for stable HUD/save values. */
export function normalizeHeroXp(xp: number): number {
  if (!Number.isFinite(xp) || xp < 0) throw new Error('hero XP must be a finite non-negative number');
  return Math.min(xp, heroXpThreshold(HERO_MAX_LEVEL));
}
