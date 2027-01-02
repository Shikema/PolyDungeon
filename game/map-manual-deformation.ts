// game/map-manual-deformation.ts
// Opt-in temporary-wall prototype for the replacement test range. It uses the
// existing obstacle TTL/collision/navigation infrastructure and no scene state.

import type { World } from '../engine/sim/world.js';
import { clearFlowField } from '../engine/sim/flowfield.js';
import { pruneExpiredObstacles, spawnWallSegment } from '../engine/sim/collision.js';
import type { MapSession } from './map-session.js';
import { RUN_ROOM_SCALE } from './content/map.js';

export const MANUAL_DEFORMATION_ID_PREFIX = 'manual_deform';
export const MANUAL_DEFORMATION_TTL_MS = 1800;
export const MANUAL_DEFORMATION_BAY = { minX: -24, maxX: -16, minY: -2, maxY: 4 } as const;

export interface ManualDeformationResult {
  ok: boolean;
  ids?: string[];
  removed?: number;
  reason?: string;
}

function testRangeWorld(session: MapSession): World | null {
  return session.activeArenaId ? null : session.world;
}

function isPrototypeObstacle(id: string): boolean {
  return id.startsWith(`${MANUAL_DEFORMATION_ID_PREFIX}_`);
}

function removePrototypeObstacles(world: World): number {
  const obstacles = world.obstacles;
  if (!obstacles) return 0;
  const kept = obstacles.filter((obstacle) => !isPrototypeObstacle(obstacle.id));
  const removed = obstacles.length - kept.length;
  if (removed > 0) {
    world.obstacles = kept;
    clearFlowField(world);
  }
  return removed;
}

export function raiseMapDeformation(session: MapSession): ManualDeformationResult {
  const world = testRangeWorld(session);
  if (!world) return { ok: false, reason: 'map deformation is only available in the test range' };
  removePrototypeObstacles(world);
  const scale = session.run ? RUN_ROOM_SCALE : 1;
  const created = spawnWallSegment(
    world,
    { x: -23 * scale, y: scale },
    { x: -17 * scale, y: scale },
    0.45 * scale,
    MANUAL_DEFORMATION_TTL_MS,
    MANUAL_DEFORMATION_ID_PREFIX,
  );
  clearFlowField(world);
  return { ok: true, ids: created.map((obstacle) => obstacle.id) };
}

export function clearMapDeformation(session: MapSession): ManualDeformationResult {
  const world = testRangeWorld(session);
  if (!world) return { ok: false, reason: 'map deformation is only available in the test range' };
  return { ok: true, removed: removePrototypeObstacles(world) };
}

/** Expire temporary walls even while the player is stationary. */
export function tickMapDeformation(world: World): void {
  const before = world.obstacles?.length ?? 0;
  pruneExpiredObstacles(world);
  if ((world.obstacles?.length ?? 0) !== before) clearFlowField(world);
}
