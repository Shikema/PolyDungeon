// engine/sim/collision.ts
// Pure spatial queries: circle overlap, arena bounds, and a spatial hash grid used to
// find neighbors in O(1) expected time — the same primitive the 3D renderer will use
// for culling thousands of entities on mobile.

import type { Actor } from './actor.js';
import type { Bounds, Obstacle, World } from './world.js';
import { allocateSpawnId } from './world.js';
import type { Circle, Vec2 } from '../core/math.js';
import { dist } from '../core/math.js';

export const actorCircle = (a: Actor): Circle => ({ pos: a.pos, r: a.radius });

export function actorsOverlap(a: Actor, b: Actor): boolean {
  if (a === b) return false;
  return dist(a.pos, b.pos) < a.radius + b.radius;
}

/** Clamp a circle position inside the arena bounds (pure; returns a new position). */
export function clampToBounds(pos: Vec2, radius: number, b: Bounds): Vec2 {
  const minX = b.minX + radius;
  const maxX = b.maxX - radius;
  const minY = b.minY + radius;
  const maxY = b.maxY - radius;
  // Degenerate bounds smaller than the circle: center it.
  const x = minX > maxX ? (b.minX + b.maxX) / 2 : Math.min(maxX, Math.max(minX, pos.x));
  const y = minY > maxY ? (b.minY + b.maxY) / 2 : Math.min(maxY, Math.max(minY, pos.y));
  return { x, y };
}

/** True if the point is inside the arena bounds. */
export function pointInBounds(p: Vec2, b: Bounds): boolean {
  return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
}

/** All living actors whose circle overlaps the given circle (broadphase via hash grid). */
export function queryCircle(world: World, center: Vec2, radius: number): Actor[] {
  const hits: Actor[] = [];
  const grid = buildGrid(world);
  for (const id of grid.query(center.x, center.y, radius)) {
    const a = world.actors.get(id);
    if (!a || !a.alive) continue;
    if (dist(center, a.pos) < radius + a.radius) hits.push(a);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Spatial hash grid — deterministic, rebuilt from live actors on demand.
// Cell size is a rough multiple of typical actor diameter; it only affects speed,
// never results (queries verify exact overlap after the broadphase).
// ---------------------------------------------------------------------------

export interface SpatialHash {
  readonly cellSize: number;
  insert(id: string, p: Vec2): void;
  query(x: number, y: number, radius: number): string[];
  size(): number;
}

export function createSpatialHash(cellSize: number): SpatialHash {
  const cells = new Map<string, string[]>();
  const key = (cx: number, cy: number) => `${cx},${cy}`;
  return {
    cellSize,
    insert(id, p) {
      const k = key(Math.floor(p.x / cellSize), Math.floor(p.y / cellSize));
      const arr = cells.get(k);
      if (arr) arr.push(id);
      else cells.set(k, [id]);
    },
    query(x, y, radius) {
      const out = new Set<string>();
      const x0 = Math.floor((x - radius) / cellSize);
      const x1 = Math.floor((x + radius) / cellSize);
      const y0 = Math.floor((y - radius) / cellSize);
      const y1 = Math.floor((y + radius) / cellSize);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const arr = cells.get(key(cx, cy));
          if (arr) for (const id of arr) out.add(id);
        }
      }
      return [...out];
    },
    size: () => cells.size,
  };
}

/** Build a spatial hash over all actors in the world. */
export function buildGrid(world: World, cellSize?: number): SpatialHash {
  const cs = cellSize ?? estimateCellSize(world);
  const grid = createSpatialHash(cs);
  for (const a of world.actors.values()) {
    if (a.alive) grid.insert(a.id, a.pos);
  }
  return grid;
}

function estimateCellSize(world: World): number {
  let maxR = 16;
  for (const a of world.actors.values()) if (a.radius > maxR) maxR = a.radius;
  return Math.max(16, maxR * 2);
}

/**
 * Resolve a proposed move for `actor` from `from` to `to` against static obstacles
 * (other living actors as circles) and arena bounds. Pure: returns the resolved
 * position. Movement blocking is positional only — damage/rules stay in the pipeline.
 */
/** Push a circle out of an axis-aligned rectangle (nearest-edge resolution). */
export function pushOutOfRect(p: Vec2, radius: number, minX: number, minY: number, maxX: number, maxY: number): Vec2 {
  // Nearest point of the rect to the circle center
  const nx = Math.min(maxX, Math.max(minX, p.x));
  const ny = Math.min(maxY, Math.max(minY, p.y));
  const dx = p.x - nx;
  const dy = p.y - ny;
  const d = Math.hypot(dx, dy);
  if (d >= radius) return p;
  if (d > 1e-9) {
    // Push along the centre-to-nearest-point vector
    const push = (radius - d) / d;
    return { x: p.x + dx * push, y: p.y + dy * push };
  }
  // Center is inside the rect: push out through the nearest side.
  const left = p.x - minX;
  const right = maxX - p.x;
  const top = p.y - minY;
  const bottom = maxY - p.y;
  const m = Math.min(left, right, top, bottom);
  if (m === left) return { x: minX - radius, y: p.y };
  if (m === right) return { x: maxX + radius, y: p.y };
  if (m === top) return { x: p.x, y: minY - radius };
  return { x: p.x, y: maxY + radius };
}

export function pruneExpiredObstacles(world: World): void {
  const list = world.obstacles;
  if (!list || list.length === 0) return;
  const kept = list.filter((o) => o.expiresAtMs === undefined || o.expiresAtMs > world.timeMs);
  if (kept.length !== list.length) world.obstacles = kept;
}

/**
 * Add temporary obstacles living for `ttlMs` (ids from the world's spawn counter,
 * expiry = world.timeMs + ttlMs). Returns the created obstacles.
 */
export function addTemporaryObstacles(world: World, rects: Omit<Obstacle, 'id' | 'expiresAtMs'>[], ttlMs: number): Obstacle[] {
  if (!world.obstacles) world.obstacles = [];
  const created: Obstacle[] = rects.map((r) => ({
    ...r,
    id: allocateSpawnId(world, 'temp_wall'),
    expiresAtMs: world.timeMs + ttlMs,
  }));
  world.obstacles.push(...created);
  return created;
}

/**
 * Raise a temporary straight wall from `a` to `b` (obstacles are axis-aligned, so
 * the segment is tiled with overlapping square blocks — a staircase wall the
 * circle collision treats as continuous). Returns the created blocks.
 */
export function spawnWallSegment(world: World, a: Vec2, b: Vec2, thickness: number, ttlMs: number): Obstacle[] {
  const len = dist(a, b);
  const size = Math.max(0.2, thickness + 0.35);
  const spacing = Math.max(0.2, thickness * 0.8);
  const count = Math.max(1, Math.ceil(len / spacing) + 1);
  const half = size / 2;
  const rects: Omit<Obstacle, 'id' | 'expiresAtMs'>[] = [];
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0.5 : i / (count - 1);
    const cx = a.x + (b.x - a.x) * t;
    const cy = a.y + (b.y - a.y) * t;
    rects.push({ minX: cx - half, maxX: cx + half, minY: cy - half, maxY: cy + half });
  }
  return addTemporaryObstacles(world, rects, ttlMs);
}

export function resolveMove(world: World, actor: Actor, to: Vec2): Vec2 {
  pruneExpiredObstacles(world);
  let p = clampToBounds(to, actor.radius, world.bounds);

  // Static obstacles (walls): push the circle out (2 passes handles corners).
  const obstacles = world.obstacles;
  if (obstacles && obstacles.length) {
    for (let pass = 0; pass < 2; pass++) {
      for (const o of obstacles) {
        p = pushOutOfRect(p, actor.radius, o.minX, o.minY, o.maxX, o.maxY);
      }
    }
    p = clampToBounds(p, actor.radius, world.bounds);
  }

  // Push out of other actors (a few relaxation iterations; deterministic order via Map).
  // Players are only clamped by other movers (non-player actors are static scenery
  // until AI layers land), so walking into a stationary enemy does not shove it.
  const skipTeam = actor.team === 'player' ? 'player' : undefined;
  for (let iter = 0; iter < 3; iter++) {
    let moved = false;
    for (const other of world.actors.values()) {
      if (other === actor || !other.alive) continue;
      if (skipTeam !== undefined && other.team === skipTeam) continue;
      const dx = p.x - other.pos.x;
      const dy = p.y - other.pos.y;
      let d = Math.hypot(dx, dy);
      const minD = actor.radius + other.radius;
      if (d >= minD) continue;
      // Perfect overlap: deterministic push along +x.
      if (d === 0) {
        p = { x: p.x + minD, y: p.y };
      } else {
        const push = (minD - d) / d;
        p = { x: p.x + dx * push, y: p.y + dy * push };
      }
      moved = true;
    }
    p = clampToBounds(p, actor.radius, world.bounds);
    if (!moved) break;
  }
  return p;
}

/**
 * True when the straight segment a → b is blocked by a static obstacle (inflated by
 * `radius`). Used by hook-line-of-sight checks: a hook may not catch a target behind
 * a wall. Pure; module-level so both the AI engine and the boss controller share one
 * implementation.
 */
export function segmentBlocked(
  obstacles: readonly Obstacle[] | undefined,
  a: Vec2,
  b: Vec2,
  radius = 0,
): boolean {
  return firstBlockingObstacle(obstacles, a, b, radius) !== null;
}

/**
 * The first obstacle (in list order) whose rectangle, inflated by `radius`, the
 * segment a → b intersects — or null when the way is clear.
 */
export function firstBlockingObstacle(
  obstacles: readonly Obstacle[] | undefined,
  a: Vec2,
  b: Vec2,
  radius = 0,
): Obstacle | null {
  if (!obstacles || obstacles.length === 0) return null;
  for (const o of obstacles) {
    const minX = o.minX - radius;
    const maxX = o.maxX + radius;
    const minY = o.minY - radius;
    const maxY = o.maxY + radius;
    // Liang–Barsky slab clip: does the segment intersect the inflated rectangle?
    let t0 = 0;
    let t1 = 1;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let ok = true;
    for (const [p, q] of [
      [-dx, a.x - minX],
      [dx, maxX - a.x],
      [-dy, a.y - minY],
      [dy, maxY - a.y],
    ] as const) {
      if (p === 0) {
        if (q < 0) {
          ok = false;
          break;
        }
      } else {
        const t = q / p;
        if (p < 0) {
          if (t > t1) {
            ok = false;
            break;
          }
          if (t > t0) t0 = t;
        } else {
          if (t < t0) {
            ok = false;
            break;
          }
          if (t < t1) t1 = t;
        }
      }
    }
    if (ok && t0 <= t1) return o;
  }
  return null;
}

/**
 * Next point to steer toward when walking from `from` to `to` (a circle of the
 * given radius moving in a world of axis-aligned rectangular obstacles): `to`
 * itself when the straight segment is clear of every obstacle inflated by the
 * radius. Otherwise a two-step detour around the first blocking obstacle,
 * classified by where the walker currently is relative to the inflated rect:
 *  - beside the rect (west/east face zone): the nearer entry corner on that side;
 *  - in the corridor past a corner (north/south of the rect): the exit corner on
 *    the target's side along the current edge.
 * Re-evaluated every tick, the regions are monotonic along the detour path, so
 * the walker rounds the rect corner by corner and never oscillates or cuts
 * through a wall; `resolveMove` additionally keeps the circle honest.
 */
export function navigationPoint(
  obstacles: readonly Obstacle[] | undefined,
  bounds: Bounds,
  from: Vec2,
  to: Vec2,
  radius: number,
): Vec2 {
  const block = firstBlockingObstacle(obstacles, from, to, radius + 0.02);
  if (!block) return to;
  const m = radius + 0.45;
  const westX = block.minX - m;
  const eastX = block.maxX + m;
  const northY = block.minY - m;
  const southY = block.maxY + m;
  const centerX = (block.minX + block.maxX) / 2;
  const centerY = (block.minY + block.maxY) / 2;
  const corner = (x: number, y: number): Vec2 => clampToBounds({ x, y }, radius, bounds);

  // Beside the rect: head for the nearer corner on the walker's own side.
  if (from.x < westX || from.x > eastX) {
    const entryX = from.x < westX ? westX : eastX;
    const a = corner(entryX, northY);
    const b = corner(entryX, southY);
    const scoreA = dist(from, a) + dist(a, to);
    const scoreB = dist(from, b) + dist(b, to);
    return scoreA <= scoreB ? a : b;
  }
  // In the corridor past a corner: exit on the target's side, along this edge.
  const rowY = from.y <= centerY ? northY : southY;
  const exitX = to.x >= centerX ? eastX : westX;
  const exit = corner(exitX, rowY);
  if (dist(from, exit) < 0.05) return to;
  return exit;
}
