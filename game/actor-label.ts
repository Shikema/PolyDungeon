// game/actor-label.ts
// Presentation-only display metadata for view/debug adapters. Gameplay definitions remain
// unchanged; this module only translates stable actor IDs/definition IDs for the view.

import type { ActorDef } from '../engine/core/definitions.js';

export interface ActorLabelSource {
  id: string;
  defId: string;
  kind: string;
}

export interface ActorStatusMetadata {
  name: string;
  hp: number;
  maxHp: number;
  /** Live AI profile, or `none` when the definition has no pattern controller. */
  ai: string;
  /** Skeleton, assembly, or actor-definition identifier used as the visual base. */
  base: string;
}

/** Textual HP for HUD/debug readouts and compact actor info; no graphical bar. */
export function formatHp(hp: number, maxHp: number): string {
  // Ceil the current value so a living actor with fractional HP never displays 0.
  return `${Math.max(0, Math.ceil(hp))} / ${Math.max(0, Math.ceil(maxHp))}`;
}

const DISPLAY_NAMES: Record<string, string> = {
  training_dummy: 'DUMMY',
  trial_guard: 'SENTINEL',
  trial_quadruped: 'QUADRUPED',
  trial_biped: 'BIPED',
};

// These two skeleton examples have distinct silhouettes, so a placement number would
// be less useful than their category name.
const UNINDEXED_DEFINITIONS = new Set(['trial_quadruped', 'trial_biped']);

export function actorDisplayName(actor: ActorLabelSource): string {
  if (actor.kind === 'boss') return 'BOSS';
  if (actor.kind === 'elite') return 'ELITE';
  if (actor.kind === 'player') return 'PLAYER';
  const base = DISPLAY_NAMES[actor.defId]
    ?? (actor.defId.replace(/^world_/, '').replace(/^field_/, '').replace(/_/g, ' ').toUpperCase() || actor.id);
  const indexed = actor.id.match(/_(\d+)$/);
  if (indexed && !UNINDEXED_DEFINITIONS.has(actor.defId)) {
    return `${base} ${Number(indexed[1]) + 1}`;
  }
  return base;
}

/**
 * Keep compact actor-info metadata available to view and debug adapters without
 * rendering a rectangular plate over the actor. Player, minion, hazard and
 * deployable actors retain their existing presentation. The optional definition
 * and live controller profile let the view show real AI/base identifiers without
 * exposing simulation internals to either renderer.
 */
export function actorStatusMetadata(
  actor: ActorLabelSource & { hp: number; maxHp: number },
  def?: ActorDef,
  controllerAiProfile?: string,
): ActorStatusMetadata | undefined {
  if (actor.kind !== 'enemy' && actor.kind !== 'dummy' && actor.kind !== 'elite' && actor.kind !== 'boss') return undefined;
  return {
    name: def?.name ?? actorDisplayName(actor),
    hp: actor.hp,
    maxHp: actor.maxHp,
    ai: controllerAiProfile ?? def?.ai?.profile ?? (def ? 'none' : 'unknown'),
    base: def?.assembly?.skeletonId ?? def?.assembly?.id ?? def?.id ?? actor.defId,
  };
}

export interface ActorLabelView {
  id: string;
  hp?: number;
  maxHp?: number;
  ai?: string;
  base?: string;
}

/**
 * Return the visible HP fraction for an actor, or undefined when the bar should
 * be hidden. Full/overfull HP and invalid metadata never produce a bar.
 */
export function actorHpBarRatio(actor: { hp?: number; maxHp?: number }): number | undefined {
  if (actor.hp === undefined || actor.maxHp === undefined || actor.maxHp <= 0) return undefined;
  if (!Number.isFinite(actor.hp) || !Number.isFinite(actor.maxHp)) return undefined;
  const ratio = actor.hp / actor.maxHp;
  if (ratio >= 1) return undefined;
  return Math.max(0, Math.min(1, ratio));
}

/** A small, readable health colour ramp shared by both renderer adapters. */
export function actorHpBarColor(ratio: number): number {
  if (ratio > 0.5) return 0x22c55e;
  if (ratio > 0.25) return 0xfbbf24;
  return 0xef4444;
}

/** Debug-only textual metadata; renderers use the compact HP bar instead. */
export function actorLabelLines(actor: ActorLabelView): string[] | undefined {
  if (
    actor.hp === undefined
    || actor.maxHp === undefined
    || actor.maxHp <= 0
    || actor.ai === undefined
    || actor.base === undefined
  ) return undefined;
  return [
    actor.id,
    `hp: ${formatHp(actor.hp, actor.maxHp)}`,
    `AI: ${actor.ai}`,
    `base: ${actor.base}`,
  ];
}
