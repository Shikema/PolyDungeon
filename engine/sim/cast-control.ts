// Serializable enemy cast control shared by base-kit reactions and enemy AI.
// Fear blocks new casts, interrupt cancels the current cast, and pause delays
// existing casts/cooldowns. None of these helpers deals damage or moves an actor.

import type { Actor } from './actor.js';

function control(actor: Actor, create = false): Actor['components']['castControl'] {
  if (!actor.components.castControl && create) actor.components.castControl = {};
  return actor.components.castControl;
}

export function castFeared(actor: Actor, nowMs: number): boolean {
  return (control(actor)?.fearUntilMs ?? 0) > nowMs;
}

export function castInterrupted(actor: Actor, nowMs: number): boolean {
  return (control(actor)?.interruptUntilMs ?? 0) > nowMs;
}

export function castPaused(actor: Actor, nowMs: number): boolean {
  return (control(actor)?.pauseUntilMs ?? 0) > nowMs;
}

/** True for a new ability activation; an existing fear-only cast may finish. */
export function castBlocked(actor: Actor, nowMs: number): boolean {
  return castFeared(actor, nowMs) || castInterrupted(actor, nowMs) || castPaused(actor, nowMs);
}

export function enemyIsCasting(actor: Actor): boolean {
  return actor.components.abilities?.cast !== undefined || actor.components.castControl?.patternCasting === true;
}

export function applyCastFear(actor: Actor, nowMs: number, durationMs: number): void {
  if (!(durationMs > 0)) return;
  const state = control(actor, true)!;
  state.fearUntilMs = Math.max(state.fearUntilMs ?? 0, nowMs + durationMs);
}

export function applyCastInterrupt(actor: Actor, nowMs: number, durationMs = 250): void {
  const state = control(actor, true)!;
  state.interruptUntilMs = Math.max(state.interruptUntilMs ?? 0, nowMs + Math.max(0, durationMs));
  state.patternCasting = false;
  delete state.patternId;
  // Cancellation deliberately leaves the already-started cooldown in place.
  if (actor.components.abilities?.cast) delete actor.components.abilities.cast;
}

export function applyCastPause(actor: Actor, nowMs: number, durationMs: number): void {
  if (!(durationMs > 0)) return;
  const state = control(actor, true)!;
  state.pauseUntilMs = Math.max(state.pauseUntilMs ?? 0, nowMs + durationMs);
  state.pauseDurationMs = durationMs;
  state.pauseCooldownShifted = false;
  const cooldowns = actor.components.abilities?.cooldowns;
  if (cooldowns) {
    for (const [id, readyAt] of Object.entries(cooldowns)) {
      if (readyAt > nowMs) cooldowns[id] = readyAt + durationMs;
    }
  }
  const cast = actor.components.abilities?.cast;
  if (cast) cast.completesAtMs += durationMs;
  const memory = actor.components.enemyAI?.abilityMemory;
  if (memory) {
    for (const id of Object.keys(memory.lastCastAtMs)) memory.lastCastAtMs[id] += durationMs;
  }
}

export function syncPatternCastState(actor: Actor, patternId: string | undefined, active: boolean): void {
  if (!actor.components.castControl) return;
  actor.components.castControl.patternCasting = active;
  if (active && patternId) actor.components.castControl.patternId = patternId;
  else delete actor.components.castControl.patternId;
}
