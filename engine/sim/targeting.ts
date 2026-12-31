// engine/sim/targeting.ts
// Shared deterministic target selection for simple combat movement.

import { isAlive, type Actor } from './actor.js';
import type { World } from './world.js';
import { dist } from '../core/math.js';

/** Nearest living player-team body, with deterministic map iteration tie-breaking. */
export function nearestLivingPlayer(world: World, from: Actor): Actor | null {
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
