// engine/sim/targeting.ts
// Shared deterministic target selection for simple combat movement.

import { isAlive, type Actor } from './actor.js';
import type { World } from './world.js';
import { dist } from '../core/math.js';

/**
 * A short-lived player index for one movement pass with stable actor membership.
 * It is deliberately not stored on World: direct Map edits between fixed steps must
 * always be observed.
 */
export interface PlayerTargetIndex {
  actors: Actor[];
  actorCount: number;
}

function refreshPlayerTargetIndex(world: World, index: PlayerTargetIndex): void {
  index.actors.length = 0;
  index.actorCount = world.actors.size;
  for (const actor of world.actors.values()) {
    if (actor.team === 'player') index.actors.push(actor);
  }
}

export function createPlayerTargetIndex(world: World): PlayerTargetIndex {
  const index: PlayerTargetIndex = { actors: [], actorCount: world.actors.size };
  refreshPlayerTargetIndex(world, index);
  return index;
}

function playerTargetIndexIsCurrent(world: World, index: PlayerTargetIndex): boolean {
  if (world.actors.size !== index.actorCount) return false;
  for (const actor of index.actors) {
    if (world.actors.get(actor.id) !== actor || actor.team !== 'player') return false;
  }
  return true;
}

/** True when `from` has an active pursuit marker on this exact player. */
export function isPursuitTarget(from: Actor, candidate: Actor): boolean {
  return (from.components.statuses ?? []).some((status) =>
    status.taunt === true && status.remainingMs > 0 && status.sourceId === candidate.id);
}

/** Select the active taunted player, or null when pursuit has expired. */
export function tauntedLivingPlayer(
  world: World,
  from: Actor,
  candidates: readonly Actor[] = [...world.actors.values()],
): Actor | null {
  const enemy = world.actors.get(from.id);
  if (!enemy) return null;
  let best: Actor | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (world.actors.get(candidate.id) !== candidate || !isAlive(candidate) || candidate.team !== 'player') continue;
    if (!isPursuitTarget(enemy, candidate)) continue;
    const distance = dist(from.pos, candidate.pos);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/** Nearest living player from a per-pass index, retaining canonical map-order ties. */
export function nearestLivingPlayerFromIndex(
  world: World,
  index: PlayerTargetIndex,
  from: Actor,
): Actor | null {
  // Revalidate cached players if a custom movement callback changes membership.
  if (!playerTargetIndexIsCurrent(world, index)) refreshPlayerTargetIndex(world, index);
  const taunted = tauntedLivingPlayer(world, from, index.actors);
  if (taunted) return taunted;
  let best: Actor | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const actor of index.actors) {
    if (world.actors.get(actor.id) !== actor || !isAlive(actor) || actor.team !== 'player') continue;
    const distance = dist(from.pos, actor.pos);
    if (distance < bestDistance) {
      best = actor;
      bestDistance = distance;
    }
  }
  return best;
}

/** Nearest living player-team body, with deterministic map iteration tie-breaking. */
export function nearestLivingPlayer(world: World, from: Actor): Actor | null {
  const players = [...world.actors.values()].filter((actor) => actor.team === 'player');
  const taunted = tauntedLivingPlayer(world, from, players);
  if (taunted) return taunted;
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
