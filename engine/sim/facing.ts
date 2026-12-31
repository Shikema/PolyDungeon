// engine/sim/facing.ts
// Shared deterministic facing rules for movement, pursuit, and attacks.
// Facing is gameplay state; renderers may choose how to present it.

import type { Actor } from './actor.js';
import type { Vec2 } from '../core/math.js';

/** Turn an actor toward a world-space point without changing its position. */
export function facePosition(actor: Actor, point: Vec2): boolean {
  const dx = point.x - actor.pos.x;
  const dy = point.y - actor.pos.y;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length <= 1e-9) return false;
  actor.facing = { x: dx / length, y: dy / length };
  return true;
}

/** Turn an actor toward another actor, including when already in range or rooted. */
export function faceActor(actor: Actor, target: Actor): boolean {
  return facePosition(actor, target.pos);
}
