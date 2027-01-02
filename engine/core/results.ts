// engine/core/results.ts
// Results produced by the combat pipeline. Every damage result retains attribution so a
// future DPS adapter can attribute damage to source/ability/type without re-deriving it.
// Results are plain serializable data; `apply` mutates the world ONLY through them.

import type { DamageType, Element, PhaseId } from './types.js';
import type { StatusModifiers } from './definitions.js';

export interface Attribution {
  sourceId: string;
  abilityId?: string;
  damageType: DamageType;
  element?: Element;
  /** True for results produced by the explicit `execute` event kind. */
  isExecution: boolean;
  tick?: number; // present for DoT ticks
}

export interface DamageResult {
  kind: 'damage';
  /** Event kind that produced this result (for replay/audit). */
  source: 'damage' | 'dotTick' | 'counterattack';
  targetId: string;
  requested: number; // raw requested amount
  blocked: number; // mitigated amount (immunity / defense)
  dealt: number; // effective amount actually applied (after hp clamp)
  lethal: boolean; // would bring hp to <= 0
  attribution: Attribution;
}

/**
 * Explicit execution result. Separate from ordinary damage: it sets hp to 0 directly
 * under the boss-AoE execution rule and is always attributed with isExecution = true.
 */
export interface HealResult {
  kind: 'heal';
  sourceId: string;
  targetId: string;
  requested: number;
  healed: number;
  abilityId?: string;
  /** Actual cumulative spend after this capped heal, folded for apply(). */
  healingCapKey?: string;
  healingCapSpent?: number;
}

export interface ExecuteResult {
  kind: 'execute';
  sourceId: string;
  targetId: string;
  patternId: string;
  phase: PhaseId;
  executed: boolean; // false when rejected by the execution context checks
  reason?: string; // why it was rejected (for tests/audit)
  attribution: Attribution;
}

export interface StatusResult {
  kind: 'statusApply';
  targetId: string;
  statusId: string;
  applied: boolean;
  reason?: string;
  durationMs?: number;
  /** Requested stack amount; apply resolves refresh versus stack policies. */
  stacks?: number;
  /** DoT data folded from the definition at preview time (apply stays result-driven). */
  tickEveryMs?: number;
  tickAmount?: number;
  tickDamageType?: DamageType;
  /** Stat modifiers folded from the definition at preview time. */
  modifiers?: StatusModifiers;
  /** Stack-scaling rule folded from the definition at preview time. */
  perStack?: boolean;
  /** Stack policy folded from the definition at preview time. */
  stacking?: 'refresh' | 'stack';
  /** Freeze threshold folded from the definition at preview time. */
  stunAtStacks?: number;
  /**
   * Freeze-into-stun: folded when THIS application reaches stunAtStacks — apply() then
   * consumes the stack buildup and applies this status (duration/modifiers folded here).
   */
  freeze?: { statusId: string; durationMs: number; modifiers?: StatusModifiers };
  /** Optional pursuit-taunt marker folded from the status definition. */
  taunt?: boolean;
  sourceId: string;
  abilityId?: string;
  attribution: { sourceId: string; abilityId?: string };
}

export interface StatusRemoveResult {
  kind: 'statusRemove';
  targetId: string;
  statusId: string;
  removed: boolean;
  reason?: string;
}

export interface SummonRemoveResult {
  kind: 'summonRemove';
  targetId: string;
  removed: boolean;
  reason?: string;
}

export interface SpawnResult {
  kind: 'spawn';
  spawnedId: string;
  actorKind: 'minion' | 'deployable' | 'hazard';
  defId: string;
  ownerId: string;
  pos: { x: number; y: number };
  /** Spawn-index slot reserved at preview time; apply advances the world counter to it. */
  spawnIndex: number;
  /** minion spawns resolve their initial phase from the definition. */
  phase?: PhaseId;
}

/** Boss attack is accepted for a data-driven pattern (full state machine is Step 6). */
export interface BossAttackResult {
  kind: 'bossAttack';
  sourceId: string;
  patternId: string;
  phase: PhaseId;
  accepted: boolean;
  reason?: string;
}

export interface NoopResult {
  kind: 'noop';
  reason: string;
}

export type CombatResult =
  | DamageResult
  | HealResult
  | ExecuteResult
  | StatusResult
  | StatusRemoveResult
  | SummonRemoveResult
  | SpawnResult
  | BossAttackResult
  | NoopResult;
