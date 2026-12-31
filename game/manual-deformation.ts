// game/manual-deformation.ts
// Small, opt-in map-deformation prototype for the manual test range only.
// It reuses temporary obstacle TTL/collision/navigation infrastructure; it is not
// enabled in training, trial, boss or elite content. The debug entry points are
// session adapters, while the world helpers remain DOM-free and deterministic.

import type { World } from '../engine/sim/world.js';
import { clearFlowField } from '../engine/sim/flowfield.js';
import { pruneExpiredObstacles, spawnWallSegment } from '../engine/sim/collision.js';
import { MANUAL_SCENE_ID } from './content/scenes.js';
import type { WorldSession } from './world.js';

export const MANUAL_DEFORMATION_ID_PREFIX = 'manual_deform';
export const MANUAL_DEFORMATION_TTL_MS = 1800;

/** A dedicated, open patch of floor in the manual range. */
export const MANUAL_DEFORMATION_BAY = {
  minX: -24,
  maxX: -16,
  minY: -2,
  maxY: 4,
} as const;

export interface ManualDeformationResult {
  ok: boolean;
  /** IDs created by a raise, or the number removed by a clear. */
  ids?: string[];
  removed?: number;
  reason?: string;
}

function manualWorld(session: WorldSession): World | null {
  const instance = session.scenes.get(session.currentSceneId);
  if (!instance || instance.def.id !== MANUAL_SCENE_ID || instance.field) return null;
  return instance.world;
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
    // Do not let a stale flow field hide the newly opened floor until its next
    // scheduled refresh. The next navigation query can rebuild immediately.
    clearFlowField(world);
  }
  return removed;
}

/** Raise one temporary wall across the manual deformation bay. */
export function raiseManualDeformation(session: WorldSession): ManualDeformationResult {
  const world = manualWorld(session);
  if (!world) return { ok: false, reason: 'map deformation is only available in the manual test range' };
  removePrototypeObstacles(world);
  const created = spawnWallSegment(
    world,
    { x: -23, y: 1 },
    { x: -17, y: 1 },
    0.45,
    MANUAL_DEFORMATION_TTL_MS,
    MANUAL_DEFORMATION_ID_PREFIX,
  );
  clearFlowField(world);
  return { ok: true, ids: created.map((obstacle) => obstacle.id) };
}

/** Remove only walls owned by this prototype, leaving static scene cover intact. */
export function clearManualDeformation(session: WorldSession): ManualDeformationResult {
  const world = manualWorld(session);
  if (!world) return { ok: false, reason: 'map deformation is only available in the manual test range' };
  return { ok: true, removed: removePrototypeObstacles(world) };
}

/**
 * Expire prototype walls even when nobody is moving. Ordinary movement collision
 * also prunes on demand, but a stationary player must still see the floor reopen.
 * The caller invokes this only for the manual scene.
 */
export function tickManualDeformation(world: World): void {
  const before = world.obstacles?.length ?? 0;
  pruneExpiredObstacles(world);
  if ((world.obstacles?.length ?? 0) !== before) clearFlowField(world);
}
