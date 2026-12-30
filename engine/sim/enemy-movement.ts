// engine/sim/enemy-movement.ts
// Deterministic simple pursuit for ordinary enemies, bosses and elites.
// This is intentionally not Deep AI: it does not choose attacks, coordinate groups,
// learn from the player, or implement skeleton-specific AI/animation models.

import type { Actor } from './actor.js';
import { isAlive } from './actor.js';
import type { World } from './world.js';
import type { Vec2 } from '../core/math.js';
import { dist } from '../core/math.js';
import { speedMultiplier } from '../core/status.js';
import { navigationPoint, resolveMove, segmentBlocked } from './collision.js';
import { isDodgeActive } from './dodge.js';

export interface EnemyMovementOptions {
  /** Scene/controller ownership can root an actor without disabling pursuit globally. */
  canMove?: (actor: Actor) => boolean;
}

const PURSUIT_KINDS = new Set<string>(['enemy', 'boss', 'elite']);

function stop(actor: Actor): void {
  actor.vel.x = 0;
  actor.vel.y = 0;
}

function nearestLivingPlayer(world: World, from: Actor): Actor | null {
  let best: Actor | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const actor of world.actors.values()) {
    if (!isAlive(actor) || actor.team !== 'player') continue;
    const distance = dist(from.pos, actor.pos);
    if (distance < bestDistance) {
      best = actor;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Advance simple enemy pursuit once per fixed step. Actors with `speed: 0`, active
 * ability casts, active dodges, or an attached locomotion component are left to their
 * existing movement owner. Minions keep their separate tickSummons behavior.
 */
export function tickEnemyMovement(world: World, dtMs: number, options: EnemyMovementOptions = {}): void {
  if (!(dtMs > 0)) throw new Error(`tickEnemyMovement: dtMs must be > 0, got ${dtMs}`);
  const dtSec = dtMs / 1000;

  for (const actor of world.actors.values()) {
    if (!isAlive(actor) || actor.team !== 'enemy' || !PURSUIT_KINDS.has(actor.kind)) continue;
    if (actor.components.locomotion) continue;
    if (actor.components.abilities?.cast) {
      stop(actor);
      continue;
    }
    // A dodge owns movement for its active window; do not erase its velocity here.
    if (isDodgeActive(actor, world.timeMs)) continue;
    if (options.canMove?.(actor) === false) {
      stop(actor);
      continue;
    }

    const target = nearestLivingPlayer(world, actor);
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
    const resolved = resolveMove(world, actor, { x: from.x + ux * travel, y: from.y + uy * travel });
    actor.pos = resolved;
    actor.vel.x = (resolved.x - from.x) / dtSec;
    actor.vel.y = (resolved.y - from.y) / dtSec;
    actor.facing = { x: ux, y: uy };
  }
}
