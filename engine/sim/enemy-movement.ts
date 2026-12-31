// engine/sim/enemy-movement.ts
// Deterministic simple pursuit for ordinary enemies, bosses and elites.
// This is intentionally not Deep AI: it does not choose attacks, coordinate groups,
// learn from the player, or implement skeleton-specific AI/animation models.

import type { Actor } from './actor.js';
import { isAlive } from './actor.js';
import { faceActor } from './facing.js';
import type { World } from './world.js';
import type { Vec2 } from '../core/math.js';
import { dist } from '../core/math.js';
import { speedMultiplier } from '../core/status.js';
import { moveActor, navigationPoint, segmentBlocked } from './collision.js';
import { isDodgeActive } from './dodge.js';
import { createPlayerTargetIndex, nearestLivingPlayerFromIndex } from './targeting.js';
import type { MapRuntime } from './map.js';

export interface EnemyMovementOptions {
  /** Scene/controller ownership can root an actor without disabling pursuit globally. */
  canMove?: (actor: Actor) => boolean;
  /** Explicit map runtime for the replacement session. */
  map?: MapRuntime;
}

const PURSUIT_KINDS = new Set<string>(['enemy', 'boss', 'elite']);

function stop(actor: Actor): void {
  actor.vel.x = 0;
  actor.vel.y = 0;
}

/**
 * Advance simple enemy pursuit once per fixed step. Actors with `speed: 0`, active
 * ability casts, active dodges, or an attached locomotion component are left to their
 * existing movement owner. Minions keep their separate tickSummons behavior.
 */
export function tickEnemyMovement(world: World, dtMs: number, options: EnemyMovementOptions = {}): void {
  if (!(dtMs > 0)) throw new Error(`tickEnemyMovement: dtMs must be > 0, got ${dtMs}`);
  const dtSec = dtMs / 1000;
  const playerTargets = createPlayerTargetIndex(world);

  for (const actor of world.actors.values()) {
    if (!isAlive(actor) || actor.team !== 'enemy' || !PURSUIT_KINDS.has(actor.kind)) continue;
    if (actor.components.locomotion) continue;
    const target = nearestLivingPlayerFromIndex(world, playerTargets, actor);
    // Facing is independent of movement ownership: a rooted, stationary, or
    // in-range enemy still turns toward the hero instead of freezing its last pose.
    if (target && !isDodgeActive(actor, world.timeMs)) faceActor(actor, target);
    if (actor.components.abilities?.cast) {
      stop(actor);
      continue;
    }
    // A dodge owns movement for its active window; do not erase its velocity here.
    if (isDodgeActive(actor, world.timeMs) || options.map?.actors.get(actor.id)?.dodge || options.map?.actors.get(actor.id)?.knockback) continue;
    if (options.canMove?.(actor) === false) {
      stop(actor);
      continue;
    }

    if (!target) {
      stop(actor);
      continue;
    }
    const reach = actor.radius + target.radius + 0.05;
    const targetDistance = dist(actor.pos, target.pos);
    if (targetDistance <= reach) {
      stop(actor);
      continue;
    }

    const speed = actor.speed * speedMultiplier(actor);
    if (!(speed > 0)) {
      stop(actor);
      continue;
    }

    const direct = !segmentBlocked(world.obstacles, actor.pos, target.pos, actor.radius + 0.02);
    const goal: Vec2 = direct
      ? target.pos
      : navigationPoint(world.obstacles, world.bounds, actor.pos, target.pos, actor.radius);
    const goalDistance = dist(actor.pos, goal);
    if (goalDistance <= 1e-9) {
      stop(actor);
      continue;
    }

    const goalIsTarget = dist(goal, target.pos) < 1e-9;
    const available = goalIsTarget ? Math.max(0, targetDistance - reach) : goalDistance;
    const travel = Math.min(available, speed * dtSec);
    if (travel <= 1e-9) {
      stop(actor);
      continue;
    }

    const ux = (goal.x - actor.pos.x) / goalDistance;
    const uy = (goal.y - actor.pos.y) / goalDistance;
    const from = { x: actor.pos.x, y: actor.pos.y };
    const resolved = moveActor(world, actor, { x: from.x + ux * travel, y: from.y + uy * travel }, options.map ? { map: options.map } : {});
    actor.vel.x = (resolved.x - from.x) / dtSec;
    actor.vel.y = (resolved.y - from.y) / dtSec;
    // Navigation may bend around a wall; the combat facing still points at the target.
    faceActor(actor, target);
  }
}
