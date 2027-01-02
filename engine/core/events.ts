// engine/core/events.ts
// The single combat-event path. Direct hits, DoT ticks, minions, deployables, hazards,
// boss attacks, and counterattacks MUST eventually flow through these event types so
// they share one resolution/attribution pipeline.
//
// Execution is a SEPARATE effect: it has its own event kind ('execute') and can never be
// expressed as a property of an ordinary damage event.

import type { DamageType, Element, PhaseId } from './types.js';

export interface DamageEvent {
  kind: 'damage';
  sourceId: string;
  targetId: string;
  damageType: DamageType;
  element?: Element;
  amount: number;
  abilityId?: string;
  /** Optional swept-projectile identity and distance for distance-scaled mechanics. */
  projectileId?: string;
  projectileDistance?: number;
  /**
   * For `pure` damage only: the underlying damage type the ability would ordinarily
   * deal. Used to detect immune-target matchups (bonus-vs-immune instead of blocking).
   * Defaults to 'pure' when absent.
   */
  baseType?: DamageType;
}

export interface DotTickEvent {
  kind: 'dotTick';
  sourceId: string;
  targetId: string;
  statusId: string;
  damageType: DamageType;
  amount: number;
  tick: number;
  abilityId?: string;
}

export interface CounterattackEvent {
  kind: 'counterattack';
  sourceId: string;
  targetId: string;
  damageType: DamageType;
  amount: number;
}

/** Explicit bounded healing; never an implicit side effect of damage or an element. */
export interface HealEvent {
  kind: 'heal';
  sourceId: string;
  targetId: string;
  amount: number;
  abilityId?: string;
  /** Optional per-encounter budget; key identifies the serializable spent counter. */
  healingCap?: number;
  healingCapKey?: string;
}

// Status application is ALWAYS explicit — element metadata never silently applies a status.
export interface StatusApplyEvent {
  kind: 'statusApply';
  sourceId: string;
  targetId: string;
  statusId: string;
  /** Explicit duration; if absent, resolved from the status definition. */
  duration?: number;
  /** Number of stacks to add; a positive integer, default 1. */
  stacks?: number;
  abilityId?: string;
}

/**
 * Explicit boss-AoE execution. Player instant-kill is limited to a telegraphed boss AoE
 * with an escape window, so the event MUST carry its execution context. The pipeline
 * rejects execution when the context is inconsistent:
 *   - source must be a living boss whose explicit phase equals `phase`;
 *   - `inDangerZone` must be true (escaped-zone contexts do not execute);
 *   - exactly one target (no map-wide execution is expressible).
 */
export interface ExecuteEvent {
  kind: 'execute';
  sourceId: string;
  targetId: string;
  abilityId?: string;
  patternId: string;
  phase: PhaseId;
  inDangerZone: boolean;
}

/** Explicit status removal (cleanse). Removal is never implicit. */
export interface StatusRemoveEvent {
  kind: 'statusRemove';
  sourceId: string;
  targetId: string;
  statusId: string;
}

export interface MinionSpawnEvent {
  kind: 'minionSpawn';
  sourceId: string;
  minionDefId: string;
  pos: { x: number; y: number };
}

export interface DeployablePlaceEvent {
  kind: 'deployablePlace';
  sourceId: string;
  deployableDefId: string;
  pos: { x: number; y: number };
}

export interface HazardArmEvent {
  kind: 'hazardArm';
  sourceId: string;
  hazardDefId: string;
  pos: { x: number; y: number };
}

export type SummonRemoveReason =
  | 'expired'
  | 'ownerDead'
  | 'dead'
  | 'reset'
  | 'definitionMissing'
  | 'missingActor';

/** Explicit lifecycle removal; no summon disappears only through direct map mutation. */
export interface SummonRemoveEvent {
  kind: 'summonRemove';
  sourceId: string;
  targetId: string;
  reason: SummonRemoveReason;
}

// Soulslike boss attack event — references a data-driven pattern (telegraph, danger,
// safe response, active hit, recovery/opening) defined in content, plus an explicit phase.
export interface BossAttackEvent {
  kind: 'bossAttack';
  sourceId: string;
  patternId: string;
  phase: PhaseId;
}

export type CombatEvent =
  | DamageEvent
  | DotTickEvent
  | CounterattackEvent
  | HealEvent
  | StatusApplyEvent
  | StatusRemoveEvent
  | ExecuteEvent
  | MinionSpawnEvent
  | DeployablePlaceEvent
  | HazardArmEvent
  | SummonRemoveEvent
  | BossAttackEvent;

export const damageEvent = (e: Omit<DamageEvent, 'kind'>): DamageEvent => ({ kind: 'damage', ...e });
export const dotTickEvent = (e: Omit<DotTickEvent, 'kind'>): DotTickEvent => ({ kind: 'dotTick', ...e });
export const counterattackEvent = (e: Omit<CounterattackEvent, 'kind'>): CounterattackEvent => ({
  kind: 'counterattack',
  ...e,
});
export const healEvent = (e: Omit<HealEvent, 'kind'>): HealEvent => ({ kind: 'heal', ...e });
export const statusApplyEvent = (e: Omit<StatusApplyEvent, 'kind'>): StatusApplyEvent => ({
  kind: 'statusApply',
  ...e,
});
export const statusRemoveEvent = (e: Omit<StatusRemoveEvent, 'kind'>): StatusRemoveEvent => ({
  kind: 'statusRemove',
  ...e,
});
export const executeEvent = (e: Omit<ExecuteEvent, 'kind'>): ExecuteEvent => ({ kind: 'execute', ...e });
export const minionSpawnEvent = (e: Omit<MinionSpawnEvent, 'kind'>): MinionSpawnEvent => ({
  kind: 'minionSpawn',
  ...e,
});
export const deployablePlaceEvent = (e: Omit<DeployablePlaceEvent, 'kind'>): DeployablePlaceEvent => ({
  kind: 'deployablePlace',
  ...e,
});
export const hazardArmEvent = (e: Omit<HazardArmEvent, 'kind'>): HazardArmEvent => ({
  kind: 'hazardArm',
  ...e,
});
export const summonRemoveEvent = (e: Omit<SummonRemoveEvent, 'kind'>): SummonRemoveEvent => ({
  kind: 'summonRemove',
  ...e,
});
export const bossAttackEvent = (e: Omit<BossAttackEvent, 'kind'>): BossAttackEvent => ({
  kind: 'bossAttack',
  ...e,
});
