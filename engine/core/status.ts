// engine/core/status.ts
// Pure status-modifier math. Statuses carry numeric modifiers (speed / incoming /
// outgoing damage) while active; the functions here are pure reads over an actor's
// active status instances — no mutation, no DOM.
//
// Stack rules:
//  - default: modifiers apply ONCE per active status (stacks do not multiply them);
//  - perStack: true → modifier scales linearly with stacks (1 + (v-1)*stacks), so a
//    slow of 0.85 gives 0.85 / 0.70 / 0.55 … — proportional to the stack count;
//  - freeze-into-stun (stunAtStacks + freezeStatusId on the def): reaching N stacks
//    consumes the buildup and applies the freeze status (a real stun instance, usually
//    speedMult 0) through the combat pipeline — see combat.ts statusApply.

import type { Actor, StatusInstance } from '../sim/actor.js';
import type { StatusDef } from './definitions.js';

export interface EffectiveModifiers {
  speedMult: number;
  damageTakenMult: number;
  damageDealtMult: number;
}

/** Per-status numeric contribution, honoring perStack and stunAtStacks. */
function contribution(s: StatusInstance, speedMult: number, damageTakenMult: number, damageDealtMult: number): {
  speed: number;
  taken: number;
  dealt: number;
} {
  const m = s.modifiers;
  let speed = 1;
  let taken = 1;
  let dealt = 1;
  // 0 stacks = consumed buildup (e.g. right after a freeze) → neutral contribution.
  if (s.stacks <= 0) return { speed, taken, dealt };
  const stacks = s.stacks;
  if (m) {
    if (m.speedMult !== undefined) {
      speed = s.perStack ? 1 + (m.speedMult - 1) * stacks : m.speedMult;
      if (speed < 0) speed = 0;
    }
    if (m.damageTakenMult !== undefined) {
      taken = s.perStack ? 1 + (m.damageTakenMult - 1) * stacks : m.damageTakenMult;
    }
    if (m.damageDealtMult !== undefined) {
      dealt = s.perStack ? 1 + (m.damageDealtMult - 1) * stacks : m.damageDealtMult;
    }
  }
  return { speed, taken, dealt };
}

/**
 * Combined modifiers from all active (remaining > 0) statuses on an actor.
 * Modifiers from different statuses multiply together.
 */
export function effectiveModifiers(actor: Actor): EffectiveModifiers {
  let speedMult = 1;
  let damageTakenMult = 1;
  let damageDealtMult = 1;
  // Owned-skill passive modifiers are persistent, folded level data. They are
  // intentionally separate from timed statuses so they survive scene transitions
  // and JSON restores without needing a artificial long-lived status.
  const ownedSkills = Object.values(actor.components.skillset?.skills ?? {});
  for (const skill of ownedSkills) {
    const modifiers = skill.passive;
    if (!modifiers) continue;
    if (modifiers.speedMult !== undefined) speedMult *= modifiers.speedMult;
    if (modifiers.damageTakenMult !== undefined) damageTakenMult *= modifiers.damageTakenMult;
    if (modifiers.damageDealtMult !== undefined) damageDealtMult *= modifiers.damageDealtMult;
  }
  const statuses = actor.components.statuses;
  if (!statuses || statuses.length === 0) return { speedMult, damageTakenMult, damageDealtMult };
  for (const s of statuses) {
    if (s.remainingMs <= 0) continue;
    if (!s.modifiers && s.stunAtStacks === undefined) continue;
    const c = contribution(s, speedMult, damageTakenMult, damageDealtMult);
    speedMult *= c.speed;
    damageTakenMult *= c.taken;
    damageDealtMult *= c.dealt;
  }
  return { speedMult, damageTakenMult, damageDealtMult };
}

export const speedMultiplier = (actor: Actor): number => effectiveModifiers(actor).speedMult;
export const damageTakenMultiplier = (actor: Actor): number => effectiveModifiers(actor).damageTakenMult;
export const damageDealtMultiplier = (actor: Actor): number => effectiveModifiers(actor).damageDealtMult;

/** True when the actor cannot move at all right now (frozen / stunned: speedMult 0). */
export function isStunned(actor: Actor): boolean {
  return speedMultiplier(actor) === 0;
}

/** True when a specific active status makes the actor fully stunned. */
export function hasStunStatus(actor: Actor): boolean {
  const statuses = actor.components.statuses;
  if (!statuses) return false;
  for (const s of statuses) {
    if (s.remainingMs > 0 && s.modifiers?.speedMult === 0) return true;
  }
  return false;
}
