// engine/core/types.ts
// Pure type/enum definitions. No live state, no DOM.

export type DamageType = 'physical' | 'magical' | 'holy' | 'cursed' | 'pure';

/**
 * How an ability produces its effect. `instant` preserves the original direct-event
 * pipeline; `melee` is the existing close-range attack; `projectile` spawns a
 * serializable travelling entity whose hits resolve later through the same pipeline.
 */
export type AttackType = 'instant' | 'melee' | 'projectile';

export function isAttackType(x: string): x is AttackType {
  return (['instant', 'melee', 'projectile'] as const).includes(x as AttackType);
}

// Elements are SEPARATE from damage types. Direct element metadata must NOT silently
// apply a status — status application is always explicit (see events.StatusApplyEvent).
export type Element = 'fire' | 'ice' | 'lightning' | 'void' | 'none';

// Status kinds are extensible; poison/curse caps are proposal-only and decided later.
export type StatusKind = 'poison' | 'curse' | 'burn' | 'slow' | 'stun' | 'shield' | (string & {});

export type ActorKind =
  | 'player'
  | 'enemy'
  | 'boss'
  | 'elite'
  | 'minion' // future modular actor, not a field forced into a monolith
  | 'deployable' // future modular system
  | 'hazard' // future modular system
  | 'merchant'; // neutral authored room NPC

export type Team = 'player' | 'enemy' | 'neutral';

/** Enemy bodies that count toward combat population and kill rewards. */
export function isEnemyCombatKind(kind: ActorKind): boolean {
  return kind === 'enemy' || kind === 'boss' || kind === 'elite' || kind === 'minion';
}

// Explicit boss phase identity: phase ids are named and their order is defined here.
export type PhaseId = 'phase_1' | 'phase_2' | 'phase_3' | 'phase_4';
export const PHASE_ORDER: readonly PhaseId[] = ['phase_1', 'phase_2', 'phase_3', 'phase_4'];

export function isDamageType(x: string): x is DamageType {
  return (['physical', 'magical', 'holy', 'cursed', 'pure'] as const).includes(x as DamageType);
}

export function isElement(x: string): x is Element {
  return (['fire', 'ice', 'lightning', 'void', 'none'] as const).includes(x as Element);
}

export function phaseIndex(id: PhaseId): number {
  const i = PHASE_ORDER.indexOf(id);
  if (i < 0) throw new Error(`Unknown phase id: ${id}`);
  return i;
}

export function nextPhase(id: PhaseId): PhaseId | null {
  const i = phaseIndex(id);
  return i + 1 < PHASE_ORDER.length ? PHASE_ORDER[i + 1] : null;
}
