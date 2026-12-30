// engine/sim/perception.ts
// Shared perception: the world's collective memory of where the player was
// last seen by ANY enemy AI. An enemy that cannot currently see the player
// (line of sight blocked) steers toward the last known position instead of
// either standing idle forever or — worse — magically tracking the player
// through walls. Sightings are recorded by whoever can see the player (minion
// ticks, boss senses) and fade after a memory window.
//
// This is a runtime cache only: it is not serialized with the world (a
// deserialized world simply starts with no shared knowledge and re-acquires
// it on the next sighting).

import type { World } from './world.js';
import type { Vec2 } from '../core/math.js';

declare module './world.js' {
  interface World {
    /** Shared last-known player position (any observer). Optional: absent = nobody saw anything yet. */
    perception?: PerceptionState;
  }
}

/** Default how long a sighting stays fresh (ms) when content does not override it. */
export const DEFAULT_PERCEPTION_MEMORY_MS = 6000;

export interface PerceptionState {
  /** Last position any observer saw the player (world coords). */
  lastKnownPos: Vec2 | null;
  /** World time of the last sighting. */
  lastSeenAtMs: number;
  /** Observer that produced the last sighting (debug/AI readouts). */
  lastObserverId: string | null;
  /** Total sightings recorded (debug/tests). */
  sightings: number;
}

export function ensurePerception(world: World): PerceptionState {
  if (!world.perception) {
    world.perception = { lastKnownPos: null, lastSeenAtMs: -1, lastObserverId: null, sightings: 0 };
  }
  return world.perception;
}

/** Record that `observerId` sees the player at `pos` right now (world.timeMs). */
export function recordSighting(world: World, observerId: string, pos: Vec2): void {
  const p = ensurePerception(world);
  p.lastKnownPos = { x: pos.x, y: pos.y };
  p.lastSeenAtMs = world.timeMs;
  p.lastObserverId = observerId;
  p.sightings += 1;
}

/**
 * The freshest shared player position, or null when nobody has seen the player
 * within `maxAgeMs`. Returns a copy — callers may not mutate the memory.
 */
export function lastKnownPlayerPosition(world: World, maxAgeMs: number = DEFAULT_PERCEPTION_MEMORY_MS): Vec2 | null {
  const p = world.perception;
  if (!p || !p.lastKnownPos) return null;
  if (world.timeMs - p.lastSeenAtMs > maxAgeMs) return null;
  return { x: p.lastKnownPos.x, y: p.lastKnownPos.y };
}

/** Forget everything (fight reset / leash): the next sighting starts fresh. */
export function clearPerception(world: World): void {
  if (!world.perception) return;
  world.perception.lastKnownPos = null;
  world.perception.lastSeenAtMs = -1;
  world.perception.lastObserverId = null;
}
