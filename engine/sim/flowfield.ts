// engine/sim/flowfield.ts
// Flow field (distance field) pathfinding for mass AI.
//
// Instead of running an A* search per enemy per tick (1000 enemies = 1000
// searches), ONE breadth-first flood from the target fills a grid with the
// distance-to-target of every cell. Steering then becomes an O(1) lookup:
// each enemy reads the direction from its cell toward the lowest-distance
// neighbour. The flood is built incrementally (a cell budget per tick) and
// queries keep reading the last COMPLETE field until the new one finishes,
// so a huge scene spreads the build cost over several ticks and no enemy
// ever waits on pathfinding.
//
// The field lives on the world (`world.flowField`, created lazily by
// `ensureFlowField`) and targets the shared last-known player position (see
// perception.ts). It is a steering aid only: final movement always goes
// through `resolveMove`, which enforces walls/actors exactly.

import type { World, Bounds } from './world.js';
import { pruneExpiredObstacles } from './collision.js';
import type { Vec2 } from '../core/math.js';

declare module './world.js' {
  interface World {
    /** Shared flow field for mass-AI steering. Optional: absent = not built yet. */
    flowField?: FlowField;
  }
}

export interface FlowField {
  /** Grid extent in world units (the bounds the grid was created for). */
  bounds: Bounds;
  cellSize: number;
  cols: number;
  rows: number;
  /** Circle radius cells must clear obstacles by (passability inflation). */
  navRadius: number;
  // --- completed field (queries read these) ---
  /** Per-cell distance to the target in CELLS; Infinity = blocked/unreached. */
  dist: Float32Array;
  /** Target the completed field was built for (null = never completed). */
  distTarget: Vec2 | null;
  /** World time when the completed field finished building. */
  builtAtMs: number;
  /** Completed builds so far (tests/debug: proves builds are shared, not per-enemy). */
  buildCount: number;
  // --- incremental build in progress ---
  building: boolean;
  buildDist: Float32Array | null;
  buildTarget: Vec2 | null;
  queue: Int32Array;
  qHead: number;
  qTail: number;
}

/** Default rebuild freshness window: obstacle changes (temp walls) refresh within it. */
export const FLOW_FIELD_REFRESH_MS = 1000;
/** Default per-tick BFS budget (cells) when a build is stepped by the caller. */
export const FLOW_FIELD_BUDGET_CELLS = 8192;
/** Hard cap on grid cells; cellSize grows to fit on huge scenes. */
export const FLOW_FIELD_MAX_CELLS = 1_000_000;

export function createFlowField(bounds: Bounds, cellSize: number, navRadius = 0.6): FlowField {
  const w = Math.max(0, bounds.maxX - bounds.minX);
  const h = Math.max(0, bounds.maxY - bounds.minY);
  let cs = Math.max(0.1, cellSize);
  let cols = Math.max(1, Math.ceil(w / cs));
  let rows = Math.max(1, Math.ceil(h / cs));
  while (cols * rows > FLOW_FIELD_MAX_CELLS) {
    cs *= 1.5;
    cols = Math.max(1, Math.ceil(w / cs));
    rows = Math.max(1, Math.ceil(h / cs));
  }
  return {
    bounds: { ...bounds },
    cellSize: cs,
    cols,
    rows,
    navRadius,
    dist: new Float32Array(cols * rows).fill(Infinity),
    distTarget: null,
    builtAtMs: -Infinity,
    buildCount: 0,
    building: false,
    buildDist: null,
    buildTarget: null,
    queue: new Int32Array(cols * rows),
    qHead: 0,
    qTail: 0,
  };
}

/** Grid cell index for a world position (clamped inside the grid). */
export function flowCellAt(ff: FlowField, pos: Vec2): { cx: number; cy: number; idx: number } {
  const cx = Math.min(ff.cols - 1, Math.max(0, Math.floor((pos.x - ff.bounds.minX) / ff.cellSize)));
  const cy = Math.min(ff.rows - 1, Math.max(0, Math.floor((pos.y - ff.bounds.minY) / ff.cellSize)));
  return { cx, cy, idx: cy * ff.cols + cx };
}

function cellCenter(ff: FlowField, cx: number, cy: number): Vec2 {
  return {
    x: ff.bounds.minX + (cx + 0.5) * ff.cellSize,
    y: ff.bounds.minY + (cy + 0.5) * ff.cellSize,
  };
}

/** A cell is passable when its center clears every obstacle inflated by navRadius. */
function cellPassable(world: World, ff: FlowField, cx: number, cy: number): boolean {
  const c = cellCenter(ff, cx, cy);
  const obstacles = world.obstacles;
  if (!obstacles) return true;
  const r = ff.navRadius;
  for (const o of obstacles) {
    if (c.x >= o.minX - r && c.x <= o.maxX + r && c.y >= o.minY - r && c.y <= o.maxY + r) return false;
  }
  return true;
}

/** Start an incremental build toward `target` (replaces any build in progress). */
function beginBuild(world: World, ff: FlowField, target: Vec2): void {
  pruneExpiredObstacles(world);
  const distArr = new Float32Array(ff.cols * ff.rows).fill(Infinity);
  const { cx, cy, idx } = flowCellAt(ff, target);
  // Seed: the target cell itself is always reachable (the target stands there
  // even when its center is squeezed between obstacles).
  distArr[idx] = 0;
  ff.buildDist = distArr;
  ff.buildTarget = { x: target.x, y: target.y };
  ff.queue[0] = idx;
  ff.qHead = 0;
  ff.qTail = 1;
  ff.building = true;
  void cx;
  void cy;
}

/** Advance the in-progress BFS by at most `budgetCells` popped cells. */
function stepBuild(world: World, ff: FlowField, budgetCells: number): void {
  if (!ff.building || !ff.buildDist) return;
  const distArr = ff.buildDist;
  let processed = 0;
  while (ff.qHead < ff.qTail && processed < budgetCells) {
    const idx = ff.queue[ff.qHead++];
    processed += 1;
    const cx = idx % ff.cols;
    const cy = (idx / ff.cols) | 0;
    const d = distArr[idx] + 1;
    // Fixed neighbour order (deterministic floods).
    if (cx > 0) visit(world, ff, distArr, cx - 1, cy, d);
    if (cx < ff.cols - 1) visit(world, ff, distArr, cx + 1, cy, d);
    if (cy > 0) visit(world, ff, distArr, cx, cy - 1, d);
    if (cy < ff.rows - 1) visit(world, ff, distArr, cx, cy + 1, d);
  }
  if (ff.qHead >= ff.qTail && ff.buildDist) {
    // Complete: swap buffers; queries start reading the new field this tick.
    ff.dist = ff.buildDist;
    ff.distTarget = ff.buildTarget;
    ff.builtAtMs = world.timeMs;
    ff.buildCount += 1;
    ff.buildDist = null;
    ff.buildTarget = null;
    ff.building = false;
    ff.qHead = 0;
    ff.qTail = 0;
  }
}

function visit(
  world: World,
  ff: FlowField,
  distArr: Float32Array,
  cx: number,
  cy: number,
  d: number,
): void {
  const idx = cy * ff.cols + cx;
  if (distArr[idx] !== Infinity) return;
  if (!cellPassable(world, ff, cx, cy)) return;
  distArr[idx] = d;
  ff.queue[ff.qTail++] = idx;
}

/**
 * Ensure the world's flow field is heading toward `target`, advancing the
 * incremental build by `budgetCells` (default FLOW_FIELD_BUDGET_CELLS). A new
 * build starts only when there is no completed field, the target moved to a
 * different cell, or the completed field is older than `refreshMs` (obstacle
 * changes such as temporary walls refresh within that window). Callers read
 * the last COMPLETE field via flowDirectionAt — never block on the build.
 */
export function ensureFlowField(
  world: World,
  target: Vec2,
  opts?: { budgetCells?: number; refreshMs?: number; cellSize?: number; navRadius?: number },
): FlowField {
  let ff = world.flowField;
  if (!ff) {
    ff = createFlowField(world.bounds, opts?.cellSize ?? 2, opts?.navRadius ?? 0.6);
    world.flowField = ff;
  }
  const refreshMs = opts?.refreshMs ?? FLOW_FIELD_REFRESH_MS;
  const needsBuild = ((): boolean => {
    if (ff.building) {
      // A build is running: restart only if its target cell is now wrong.
      if (ff.buildTarget) {
        const a = flowCellAt(ff, ff.buildTarget);
        const b = flowCellAt(ff, target);
        return a.idx !== b.idx;
      }
      return false;
    }
    if (!ff.distTarget) return true;
    if (world.timeMs - ff.builtAtMs > refreshMs) return true;
    const a = flowCellAt(ff, ff.distTarget);
    const b = flowCellAt(ff, target);
    return a.idx !== b.idx;
  })();
  if (needsBuild) beginBuild(world, ff, target);
  stepBuild(world, ff, opts?.budgetCells ?? FLOW_FIELD_BUDGET_CELLS);
  return ff;
}

/**
 * Steering direction at `pos` from the last COMPLETE field: unit vector toward
 * the neighbouring cell with the smallest distance (ties: fixed scan order).
 * Null when no field has completed yet or the cell is blocked/unreached —
 * callers fall back to direct steering or A*.
 */
export function flowDirectionAt(ff: FlowField, pos: Vec2): Vec2 | null {
  if (!ff.distTarget) return null;
  const { cx, cy, idx } = flowCellAt(ff, pos);
  const here = ff.dist[idx];
  if (here === Infinity) return null;
  if (here === 0) {
    // Standing in the target cell: head for the target point itself.
    const dx = ff.distTarget.x - pos.x;
    const dy = ff.distTarget.y - pos.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return null;
    return { x: dx / len, y: dy / len };
  }
  let bestIdx = -1;
  let bestDist = here;
  let bestCx = cx;
  let bestCy = cy;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      if (ox === 0 && oy === 0) continue;
      const nx = cx + ox;
      const ny = cy + oy;
      if (nx < 0 || ny < 0 || nx >= ff.cols || ny >= ff.rows) continue;
      const ni = ny * ff.cols + nx;
      const nd = ff.dist[ni];
      if (nd < bestDist) {
        bestDist = nd;
        bestIdx = ni;
        bestCx = nx;
        bestCy = ny;
      }
    }
  }
  if (bestIdx === -1) return null;
  const c = cellCenter(ff, bestCx, bestCy);
  const dx = c.x - pos.x;
  const dy = c.y - pos.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return null;
  return { x: dx / len, y: dy / len };
}

/** Approximate remaining distance (world units) to the field target at `pos`. */
export function flowDistanceAt(ff: FlowField, pos: Vec2): number {
  if (!ff.distTarget) return Infinity;
  const { idx } = flowCellAt(ff, pos);
  const d = ff.dist[idx];
  return d === Infinity ? Infinity : d * ff.cellSize;
}

/** Drop the world's flow field (fight reset): next ensure rebuilds from scratch. */
export function clearFlowField(world: World): void {
  world.flowField = undefined;
}
