// engine/sim/locomotion.ts
// Deterministic autonomous movement for actors with an optional LocomotionComponent.
// This is gameplay state, separate from primitive assemblies and presentation poses.

import type { Actor } from './actor.js';
import { isAlive } from './actor.js';
import type { Vec2 } from '../core/math.js';
import { speedMultiplier } from '../core/status.js';
import { isDodgeActive } from './dodge.js';
import { faceActor } from './facing.js';
import { createPlayerTargetIndex, nearestLivingPlayerFromIndex } from './targeting.js';
import { moveActor } from './collision.js';
import type { World } from './world.js';
import type { MapRuntime } from './map.js';

function stop(actor: Actor): void {
  actor.vel.x = 0;
  actor.vel.y = 0;
}

/** Replace a patrol with one destination; returns false for actors without the component. */
export function setLocomotionTarget(actor: Actor, target: Vec2): boolean {
  const component = actor.components.locomotion;
  if (!component || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return false;
  component.waypoints = [{ x: target.x, y: target.y }];
  component.waypointIndex = 0;
  return true;
}

/**
 * Advance autonomous movement once per fixed step. Ground actors use ordinary wall
 * and actor collision; fly actors ignore static walls but retain bounds and actor
 * separation. Casts root, active dodges retain their velocity, and statuses modify speed.
 */
export function tickLocomotion(world: World, dtMs: number, map?: MapRuntime): void {
  if (!(dtMs > 0)) throw new Error(`tickLocomotion: dtMs must be > 0, got ${dtMs}`);
  const dtSec = dtMs / 1000;
  const playerTargets = createPlayerTargetIndex(world);

  for (const actor of world.actors.values()) {
    const component = actor.components.locomotion;
    if (!component) continue;
    if (!isAlive(actor)) {
      stop(actor);
      continue;
    }
    const heroTarget = actor.team === 'enemy' ? nearestLivingPlayerFromIndex(world, playerTargets, actor) : null;
    if (heroTarget && !isDodgeActive(actor, world.timeMs)) faceActor(actor, heroTarget);
    if (actor.components.abilities?.cast) {
      stop(actor);
      continue;
    }
    // Dodge owns movement for its active window; do not erase its velocity here.
    if (isDodgeActive(actor, world.timeMs) || map?.actors.get(actor.id)?.dodge || map?.actors.get(actor.id)?.knockback) continue;

    const speed = component.speed * speedMultiplier(actor);
    if (!(speed > 0)) {
      stop(actor);
      continue;
    }
    const target = component.waypoints[component.waypointIndex];
    if (!target) {
      stop(actor);
      continue;
    }
    const dx = target.x - actor.pos.x;
    const dy = target.y - actor.pos.y;
    const distance = Math.hypot(dx, dy);
    if (!Number.isFinite(distance)) {
      stop(actor);
      continue;
    }
    if (distance <= component.arrivalRadius) {
      component.waypointIndex = (component.waypointIndex + 1) % component.waypoints.length;
      stop(actor);
      continue;
    }

    const direction = { x: dx / distance, y: dy / distance };
    const travel = Math.min(distance, speed * dtSec);
    const from = actor.pos;
    const resolved = moveActor(
      world,
      actor,
      { x: from.x + direction.x * travel, y: from.y + direction.y * travel },
      { ignoreObstacles: component.mode === 'fly', ...(map ? { map } : {}) },
    );
    // Report actual resolved motion to the view, so a blocked actor does not walk in place.
    actor.vel.x = (resolved.x - from.x) / dtSec;
    actor.vel.y = (resolved.y - from.y) / dtSec;
    if (heroTarget) faceActor(actor, heroTarget);
    else actor.facing = direction;
  }
}
