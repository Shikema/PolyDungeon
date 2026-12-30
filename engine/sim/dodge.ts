// engine/sim/dodge.ts
// Active dodge is a movement/invulnerability action, NOT an AbilityDef. It has its own
// serializable actor component so saves and deterministic fixed-step replays retain it.

import type { Actor } from './actor.js';
import { isAlive } from './actor.js';
import type { Vec2 } from '../core/math.js';
import { isStunned } from '../core/status.js';
import type { World } from './world.js';

/** Duration is expressed in tenths of a second at the content/design boundary. */
export const DODGE_DURATION_TENTHS = 2; // 0.2 s
export const DODGE_DURATION_MS = DODGE_DURATION_TENTHS * 100;
/** Hard anti-abuse cooldown: invulnerability cannot be chained into immortality. */
export const DODGE_COOLDOWN_MS = 2000;
/** Standard dodge dash multiplier; perfect dodge adds the separate adrenaline buff. */
export const DODGE_SPEED_MULTIPLIER = 3;

export interface DodgeActivationResult {
  actorId: string;
  accepted: boolean;
  reason?: string;
}

const CLOCK_EPSILON_MS = 1e-9;

function rejected(actorId: string, reason: string): DodgeActivationResult {
  return { actorId, accepted: false, reason };
}

/** Absolute timestamp at which the dodge cooldown ends. */
export function dodgeCooldownRemaining(actor: Actor, nowMs: number): number {
  const readyAt = actor.components.dodge?.cooldownUntilMs ?? 0;
  const remaining = readyAt - nowMs;
  return remaining > CLOCK_EPSILON_MS ? remaining : 0;
}

/** True during the active dash/invulnerability window, using the world clock. */
export function isDodgeActive(actor: Actor, nowMs: number): boolean {
  const until = actor.components.dodge?.activeUntilMs;
  return until !== undefined && nowMs < until && until - nowMs > CLOCK_EPSILON_MS;
}

/** Combat reads this instead of mutating the shared `Actor.invulnerable` flag. */
export function isDodgeInvulnerable(actor: Actor, nowMs: number): boolean {
  return isAlive(actor) && isDodgeActive(actor, nowMs);
}

/**
 * Request a dodge in the CURRENT movement direction. A zero direction is rejected:
 * facing an enemy must never become an accidental dodge toward that enemy.
 */
export function requestDodge(world: World, actorId: string, direction: Vec2): DodgeActivationResult {
  const actor = world.actors.get(actorId);
  if (!actor) return rejected(actorId, `actor '${actorId}' is missing`);
  if (!isAlive(actor)) return rejected(actorId, 'actor is dead');
  if (actor.components.abilities?.cast) return rejected(actorId, 'cast already in progress');
  if (isStunned(actor)) return rejected(actorId, 'actor is stunned');

  const length = Math.hypot(direction.x, direction.y);
  if (!Number.isFinite(length) || length <= 1e-9) {
    return rejected(actorId, 'dodge requires a nonzero movement direction');
  }
  const now = world.timeMs;
  if (isDodgeActive(actor, now)) return rejected(actorId, 'dodge already active');
  if (dodgeCooldownRemaining(actor, now) > 0) return rejected(actorId, 'dodge is on cooldown');

  const component = actor.components.dodge ?? { cooldownUntilMs: 0 };
  actor.components.dodge = {
    ...component,
    cooldownUntilMs: now + DODGE_COOLDOWN_MS,
    activeUntilMs: now + DODGE_DURATION_MS,
    direction: { x: direction.x / length, y: direction.y / length },
    speed: actor.speed * DODGE_SPEED_MULTIPLIER,
  };
  return { actorId, accepted: true };
}

/** Cancel only the active window; the cooldown remains to prevent dodge abuse. */
export function cancelDodge(actor: Actor): boolean {
  const component = actor.components.dodge;
  if (!component || component.activeUntilMs === undefined) return false;
  delete component.activeUntilMs;
  delete component.direction;
  delete component.speed;
  return true;
}
