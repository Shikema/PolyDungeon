// engine/core/combat-contracts.ts
// Contract types for the pure combat pipeline. Implementation: engine/core/combat.ts.

import type { CombatEvent, DamageEvent, StatusApplyEvent } from './events.js';
import type { CombatResult, DamageResult, StatusResult } from './results.js';
import type { ProjectileInstance } from './projectile.js';
import type { World } from '../sim/world.js';
import type { Actor, AbilityCastState } from '../sim/actor.js';
import type { AbilityDef, DefinitionSet } from './definitions.js';
import type { DamageType, Element } from './types.js';

/**
 * preview(event, world) → CombatResult
 * MUST NOT mutate `world` (nor any actor inside it). Pure calculation.
 */
export type PreviewFn = (event: CombatEvent, world: World) => CombatResult;

/**
 * apply(result, world) → void
 * MUST mutate `world` ONLY through the data carried by `result` (the same result path
 * preview produced). Never re-derive outcomes from the event.
 */
export type ApplyFn = (result: CombatResult, world: World) => void;

/**
 * resolveEvent(world, event) → CombatResult
 * Orchestration: result = preview(event, world); apply(result, world); return result.
 */
export type ResolveEventFn = (world: World, event: CombatEvent) => CombatResult;

export interface CombatPipeline {
  preview: PreviewFn;
  apply: ApplyFn;
  resolveEvent: ResolveEventFn;
  /** Immutable definitions supplied by the pipeline factory; useful to sim runtimes. */
  readonly definitions?: DefinitionSet;
  /** Optional scene-installed automatic hero reactions; core combat stays generic. */
  afterDamage?: (world: World, pipeline: CombatPipeline, event: DamageEvent, result: DamageResult) => void;
  /** Scene reactions that must run after every target of a direct cast has resolved. */
  afterDirectCast?: (world: World, pipeline: CombatPipeline, caster: Actor, def: AbilityDef, cast: AbilityCastState) => void;
  afterStatusApply?: (world: World, pipeline: CombatPipeline, event: StatusApplyEvent, result: StatusResult) => void;
  /** Return true to consume an incoming projectile without resolving its hit. */
  beforeProjectileHit?: (world: World, pipeline: CombatPipeline, projectile: ProjectileInstance, target: Actor) => boolean;
  afterProjectileMiss?: (world: World, pipeline: CombatPipeline, projectile: ProjectileInstance, target: Actor) => void;
  onEnemyMiss?: (world: World, pipeline: CombatPipeline, source: Actor, target: Actor) => void;
}

export interface CombatPipelineDeps {
  /** Definitions needed for defense/immunity, status lookups, spawns, patterns. */
  definitions: DefinitionSet;
  /**
   * Optional non-lethal defense reduction (requested → postDefense). Formulas for live
   * balance are UNDECIDED; default leaves the amount unchanged. Must be pure.
   */
  mitigation?: (requested: number, target: Actor) => number;
  /**
   * Optional arena/element damage multiplier (pure): returns a multiplier for this
   * hit (e.g. fire ×1.25 under an elemental-surge arena modifier). Applied after
   * status multipliers, before mitigation; non-positive/non-finite results are
   * treated as 1. Absent = 1 (no change).
   */
  damageMultiplier?: (ctx: DamageMultiplierContext) => number;
}

/** Context handed to the damageMultiplier dep for one hit. */
export interface DamageMultiplierContext {
  /** Amount after status dealt/taken multipliers. */
  requested: number;
  sourceId: string;
  target: Actor;
  damageType: DamageType;
  element?: Element;
  abilityId?: string;
}

/** Pure damage model: bonus vs immune instead of map clearing. */
export type PureDamageOptions = {
  /** Multiplier against immune-target matchups (proposal value only: 1.5). */
  bonusVsImmune: number;
};
