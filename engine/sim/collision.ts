// engine/sim/collision.ts
// Pure spatial queries: circle overlap, arena bounds, and a spatial hash grid used to
// find neighbors in O(1) expected time — the same primitive the 3D renderer will use
// for culling thousands of entities on mobile.

import { isGroundEffectActor, type Actor } from './actor.js';
import type { Bounds, Obstacle, World } from './world.js';
import { allocateSpawnId } from './world.js';
import type { Circle, Vec2 } from '../core/math.js';
import { dist } from '../core/math.js';
import type { MapRuntime } from './map.js';
import { moveMapActor, resolveMapActorPosition } from './map.js';

declare module './world.js' {
  interface World {
    /** Cached spatial hash for actor separation on large scenes (rebuilt per tick stamp). */
    actorGrid?: { stamp: string; grid: SpatialHash; maxRadius: number };
  }
}

/** Actor count above which separation switches from a full scan to the spatial hash. */
export const ACTOR_GRID_THRESHOLD = 96;

export const actorCircle = (a: Actor): Circle => ({ pos: a.pos, r: a.radius });

export function actorsOverlap(a: Actor, b: Actor): boolean {
  if (a === b || isGroundEffectActor(a) || isGroundEffectActor(b)) return false;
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

/** All living solid-body actors whose circle overlaps the given circle (broadphase via hash grid). */
export function queryCircle(world: World, center: Vec2, radius: number): Actor[] {
  const hits: Actor[] = [];
  const grid = buildGrid(world);
  for (const id of grid.query(center.x, center.y, radius)) {
    const a = world.actors.get(id);
    if (!a || !a.alive || isGroundEffectActor(a)) continue;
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
  /** Move an existing id between cells without rebuilding the whole broadphase. */
  move(id: string, from: Vec2, to: Vec2): void;
  query(x: number, y: number, radius: number): string[];
  /** Broadphase query for a world-space rectangle; exact narrowphase is caller-owned. */
  queryAabb(minX: number, minY: number, maxX: number, maxY: number): string[];
  size(): number;
}

export function createSpatialHash(cellSize: number): SpatialHash {
  const cells = new Map<string, string[]>();
  const key = (cx: number, cy: number) => `${cx},${cy}`;
  const queryAabb = (minX: number, minY: number, maxX: number, maxY: number): string[] => {
    const out = new Set<string>();
    const x0 = Math.floor(minX / cellSize);
    const x1 = Math.floor(maxX / cellSize);
    const y0 = Math.floor(minY / cellSize);
    const y1 = Math.floor(maxY / cellSize);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const arr = cells.get(key(cx, cy));
        if (arr) for (const id of arr) out.add(id);
      }
    }
    return [...out];
  };
  return {
    cellSize,
    insert(id, p) {
      const k = key(Math.floor(p.x / cellSize), Math.floor(p.y / cellSize));
      const arr = cells.get(k);
      if (arr) arr.push(id);
      else cells.set(k, [id]);
    },
    move(id, from, to) {
      const fromKey = key(Math.floor(from.x / cellSize), Math.floor(from.y / cellSize));
      const toKey = key(Math.floor(to.x / cellSize), Math.floor(to.y / cellSize));
      if (fromKey === toKey) return;
      const previous = cells.get(fromKey);
      if (previous) {
        const index = previous.indexOf(id);
        if (index >= 0) previous.splice(index, 1);
        if (previous.length === 0) cells.delete(fromKey);
      }
      const destination = cells.get(toKey);
      if (destination) destination.push(id);
      else cells.set(toKey, [id]);
    },
    query(x, y, radius) {
      return queryAabb(x - radius, y - radius, x + radius, y + radius);
    },
    queryAabb,
    size: () => cells.size,
  };
}

/** Build a spatial hash over all actors in the world. */
export function buildGrid(world: World, cellSize?: number): SpatialHash {
  const cs = cellSize ?? estimateCellSize(world);
  const grid = createSpatialHash(cs);
  for (const a of world.actors.values()) {
    if (a.alive && !isGroundEffectActor(a)) grid.insert(a.id, a.pos);
  }
  return grid;
}

function estimateCellSize(world: World): number {
  let maxR = 16;
  for (const a of world.actors.values()) if (!isGroundEffectActor(a) && a.radius > maxR) maxR = a.radius;
  return Math.max(16, maxR * 2);
}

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
  // Fast path (hot in resolveMove): nothing expired → no allocation.
  if (!list.some((o) => o.expiresAtMs !== undefined && o.expiresAtMs <= world.timeMs)) return;
  const kept = list.filter((o) => o.expiresAtMs === undefined || o.expiresAtMs > world.timeMs);
  if (kept.length !== list.length) {
    world.obstacles = kept;
    // Flow-field construction imports this module, so invalidate its optional cache
    // directly instead of introducing a runtime circular import. Otherwise a wall
    // can disappear here while an older cached route still treats it as solid.
    (world as World & { flowField?: unknown }).flowField = undefined;
  }
}

/**
 * Add temporary obstacles living for `ttlMs` (ids from the world's spawn counter,
 * expiry = world.timeMs + ttlMs). `idPrefix` lets a scene-owned prototype identify
 * and remove only its own obstacles; `ownerId` provides durable ownership through
 * serialization and scoped reset cleanup. Returns the created obstacles.
 */
export function addTemporaryObstacles(
  world: World,
  rects: Omit<Obstacle, 'id' | 'expiresAtMs'>[],
  ttlMs: number,
  idPrefix = 'temp_wall',
  ownerId?: string,
): Obstacle[] {
  if (!world.obstacles) world.obstacles = [];
  const created: Obstacle[] = rects.map((r) => ({
    ...r,
    id: allocateSpawnId(world, idPrefix),
    expiresAtMs: world.timeMs + ttlMs,
    ...(ownerId !== undefined ? { ownerId } : {}),
  }));
  world.obstacles.push(...created);
  if (created.length > 0) {
    // Navigation is derived from obstacle geometry. Invalidate immediately rather
    // than waiting for the next periodic refresh, which can leave AI steering through
    // a newly raised wall for up to FLOW_FIELD_REFRESH_MS.
    (world as World & { flowField?: unknown }).flowField = undefined;
  }
  return created;
}

/**
 * Raise a temporary straight wall from `a` to `b` (obstacles are axis-aligned, so
 * the segment is tiled with overlapping square blocks — a staircase wall the
 * circle collision treats as continuous). Returns the created blocks.
 */
export function spawnWallSegment(
  world: World,
  a: Vec2,
  b: Vec2,
  thickness: number,
  ttlMs: number,
  idPrefix = 'temp_wall',
  ownerId?: string,
): Obstacle[] {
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
  return addTemporaryObstacles(world, rects, ttlMs, idPrefix, ownerId);
}

export interface ResolveMoveOptions {
  /** Fly mode ignores static walls, while bounds and actor separation still apply. */
  ignoreObstacles?: boolean;
  /** Explicit standalone map runtime for the replacement session; never read from World. */
  map?: MapRuntime;
}

/** Project a point through the hard bounds/obstacle constraints. */
function resolveStaticPosition(
  world: World,
  actor: Actor,
  point: Vec2,
  ignoreObstacles: boolean,
): Vec2 {
  let p = clampToBounds(point, actor.radius, world.bounds);
  const obstacles = world.obstacles;
  if (!ignoreObstacles && obstacles && obstacles.length) {
    for (let pass = 0; pass < 2; pass++) {
      for (const o of obstacles) {
        p = pushOutOfRect(p, actor.radius, o.minX, o.minY, o.maxX, o.maxY);
      }
    }
    p = clampToBounds(p, actor.radius, world.bounds);
  }
  return p;
}

/**
 * Resolve a proposed move for `actor` to `to` against static obstacles (unless
 * `ignoreObstacles` is set), other living solid-body actors as circles, and arena bounds.
 * Ground effects do not participate in actor separation. Pure: returns the resolved position.
 * Movement blocking is positional only — damage/rules stay in the pipeline.
 */
function resolveWorldMove(world: World, actor: Actor, to: Vec2, ignoreObstacles: boolean): Vec2 {
  pruneExpiredObstacles(world);
  const desired = resolveStaticPosition(world, actor, to, ignoreObstacles);

  // A floor effect has no solid body of its own. Static walls still constrain its
  // placement, but living bodies must not push it either.
  if (isGroundEffectActor(actor)) return desired;

  // This resolver moves only the requesting actor; other actors are not displaced.
  // Small scenes scan every actor; large scenes use the cached spatial hash.
  const useGrid = world.actors.size >= ACTOR_GRID_THRESHOLD;
  let separated = pushOutOfActors(world, actor, desired, useGrid);
  separated = clampToBounds(separated, actor.radius, world.bounds);
  const p = resolveStaticPosition(world, actor, separated, ignoreObstacles);
  const staticProjectionChanged = Math.abs(p.x - separated.x) > 1e-9 || Math.abs(p.y - separated.y) > 1e-9;

  // In a narrow corridor, the final wall projection can put the mover back inside
  // another body. Only invoke the boundary search when that projection actually
  // moved the actor; ordinary crowd relaxation retains its original behaviour.
  if (!staticProjectionChanged || positionSatisfiesConstraints(world, actor, p, ignoreObstacles)) return p;
  return findConstraintFreePosition(world, actor, desired, p, ignoreObstacles) ?? p;
}

/**
 * Pure movement query. With an explicit map, the map core performs the final
 * horizontal resolution without mutating actor/support state. Live movement uses
 * `moveActor` below so the map remains authoritative when it rejects a move.
 */
export function resolveMove(world: World, actor: Actor, to: Vec2, options: ResolveMoveOptions = {}): Vec2 {
  const resolved = resolveWorldMove(world, actor, to, options.ignoreObstacles === true);
  if (!options.map) return resolved;
  const mapActor = options.map.actors.get(actor.id);
  if (!mapActor || (mapActor as unknown) !== (actor as unknown)) {
    throw new Error(`resolveMove: actor '${actor.id}' is not registered in the explicit map runtime`);
  }
  return resolveMapActorPosition(options.map, actor.id, resolved);
}

/** Separate a point from all living solid bodies known to the current broadphase. */
function pushOutOfActors(world: World, actor: Actor, point: Vec2, useGrid: boolean): Vec2 {
  let p = point;
  // The same candidate list is cleared and reused across the three relaxation
  // passes; this avoids temporary arrays for every moving body in a crowd.
  const candidates: Actor[] = [];
  for (let iter = 0; iter < 3; iter++) {
    let moved = false;
    candidates.length = 0;
    if (useGrid) {
      const stamp = `${world.tick}:${world.timeMs}`;
      let cached = world.actorGrid;
      if (!cached || cached.stamp !== stamp) {
        // Fine-grained hash for BODY separation (cell ~4 units — the render
        // grid's ≥16 cells would pack ~80 bodies per cell and defeat the
        // pruning). maxRadius sizes the query below.
        const grid = createSpatialHash(4);
        let maxRadius = 0;
        for (const a of world.actors.values()) {
          if (!a.alive || isGroundEffectActor(a)) continue;
          grid.insert(a.id, a.pos);
          if (a.radius > maxRadius) maxRadius = a.radius;
        }
        cached = { stamp, grid, maxRadius };
        world.actorGrid = cached;
      }
      for (const id of cached.grid.query(p.x, p.y, actor.radius + cached.maxRadius + 0.5)) {
        const other = world.actors.get(id);
        if (other) candidates.push(other);
      }
    } else {
      for (const other of world.actors.values()) candidates.push(other);
    }
    const skipTeam = actor.team === 'player' ? 'player' : undefined;
    for (const other of candidates) {
      if (other === actor || !other.alive || isGroundEffectActor(other)) continue;
      if (skipTeam !== undefined && other.team === skipTeam) continue;
      const dx = p.x - other.pos.x;
      const dy = p.y - other.pos.y;
      const d = Math.hypot(dx, dy);
      const minD = actor.radius + other.radius;
      if (d >= minD) continue;
      // Perfect overlap: deterministic push along +x.
      if (d === 0) p = { x: p.x + minD, y: p.y };
      else {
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

/** Check both constraint layers without changing any actor or obstacle. */
function positionSatisfiesConstraints(
  world: World,
  actor: Actor,
  point: Vec2,
  ignoreObstacles: boolean,
): boolean {
  const projected = resolveStaticPosition(world, actor, point, ignoreObstacles);
  if (Math.abs(projected.x - point.x) > 1e-7 || Math.abs(projected.y - point.y) > 1e-7) return false;
  if (isGroundEffectActor(actor)) return true;
  const skipTeam = actor.team === 'player' ? 'player' : undefined;
  for (const other of world.actors.values()) {
    if (other === actor || !other.alive || isGroundEffectActor(other)) continue;
    if (skipTeam !== undefined && other.team === skipTeam) continue;
    if (dist(point, other.pos) + 1e-7 < actor.radius + other.radius) return false;
  }
  return true;
}

/**
 * Rare narrow-corridor fallback. The closest free point normally lies on one of
 * the actor/wall constraint boundaries, so sample those boundaries deterministically
 * and choose the candidate nearest to the originally requested position.
 */
function findConstraintFreePosition(
  world: World,
  actor: Actor,
  desired: Vec2,
  fallback: Vec2,
  ignoreObstacles: boolean,
): Vec2 | undefined {
  const candidates: Vec2[] = [desired, fallback];
  const skipTeam = actor.team === 'player' ? 'player' : undefined;
  const nearby: Actor[] = [];
  for (const other of world.actors.values()) {
    if (other === actor || !other.alive || isGroundEffectActor(other)) continue;
    if (skipTeam !== undefined && other.team === skipTeam) continue;
    const reach = actor.radius + other.radius + 8;
    if (dist(desired, other.pos) <= reach || dist(fallback, other.pos) <= reach) nearby.push(other);
  }
  // Dense crowds already have a stable iterative relaxation path. The expensive
  // boundary search is for the sparse corridor/pocket case where that path can
  // cycle between a wall and one or two bodies.
  if (nearby.length > 8) return undefined;
  for (const other of nearby) {
    const radius = actor.radius + other.radius + 1e-6;
    for (let i = 0; i < 32; i++) {
      const angle = (i / 32) * Math.PI * 2;
      candidates.push({ x: other.pos.x + Math.cos(angle) * radius, y: other.pos.y + Math.sin(angle) * radius });
    }
  }
  // Include wall tangents as well as actor tangents; this matters when several
  // bodies form a pocket and no single actor circle contains the free point.
  if (!ignoreObstacles) {
    for (const obstacle of world.obstacles ?? []) {
      const r = actor.radius + 1e-6;
      const minX = obstacle.minX - r;
      const maxX = obstacle.maxX + r;
      const minY = obstacle.minY - r;
      const maxY = obstacle.maxY + r;
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        const x = minX + (maxX - minX) * t;
        const y = minY + (maxY - minY) * t;
        candidates.push(
          { x, y: minY }, { x, y: maxY },
          { x: minX, y }, { x: maxX, y },
        );
      }
    }
  }
  // A small radial search covers free pockets bounded by arena edges rather than
  // by a nearby actor. Keep it bounded: this path is only for impossible-looking
  // overlap/projection cycles, not the normal movement hot path.
  for (const radius of [0.5, 1, 2, 4, 8]) {
    for (let i = 0; i < 32; i++) {
      const angle = (i / 32) * Math.PI * 2;
      candidates.push({ x: desired.x + Math.cos(angle) * radius, y: desired.y + Math.sin(angle) * radius });
    }
  }
  candidates.sort((a, b) => {
    const da = (a.x - desired.x) ** 2 + (a.y - desired.y) ** 2;
    const db = (b.x - desired.x) ** 2 + (b.y - desired.y) ** 2;
    return da - db || a.x - b.x || a.y - b.y;
  });
  for (const candidate of candidates) {
    const point = clampToBounds(candidate, actor.radius, world.bounds);
    // Do not let the fallback teleport to the far side of a wall merely because
    // that endpoint is free. The normal resolver remains endpoint-based; this
    // extra guard applies only to the exceptional boundary search.
    if (!ignoreObstacles && world.obstacles?.length && segmentBlocked(world.obstacles, actor.pos, point, actor.radius)) continue;
    if (positionSatisfiesConstraints(world, actor, point, ignoreObstacles)) return point;
  }
  return undefined;
}

/** Invalidate the actor broadphase after a live position or membership change. */
export function invalidateActorGrid(world: World): void {
  world.actorGrid = undefined;
}

/**
 * Resolve and commit one actor movement while keeping the optional spatial hash
 * coherent. `resolveMove` remains pure for queries; live movement must use this
 * wrapper (or explicitly invalidate the grid after a direct position change).
 */
export function moveActor(
  world: World,
  actor: Actor,
  to: Vec2,
  options: ResolveMoveOptions = {},
): Vec2 {
  const previous = { x: actor.pos.x, y: actor.pos.y };
  const resolved = resolveWorldMove(world, actor, to, options.ignoreObstacles === true);
  let finalPosition = resolved;
  if (options.map) {
    const mapActor = options.map.actors.get(actor.id);
    if (!mapActor || (mapActor as unknown) !== (actor as unknown)) {
      throw new Error(`moveActor: actor '${actor.id}' is not registered in the explicit map runtime`);
    }
    // Ordinary combat movement resolves walls/bodies first, then the map core owns
    // debris support and vertical state. Active map dodge/knockback is ticked by the
    // map runtime and must not be moved a second time here.
    if (!mapActor.dodge && !mapActor.knockback) {
      moveMapActor(options.map, actor.id, resolved);
    }
    // The map owns the final body position. If it rejected the move (dead body,
    // active dodge/knockback, debris or a floor rim), never fall back to the
    // world-only resolved position and move the actor a second time.
    finalPosition = { x: actor.pos.x, y: actor.pos.y };
  }
  const z = (actor.pos as Vec2 & { z?: number }).z;
  actor.pos = z === undefined ? finalPosition : { ...finalPosition, z } as Vec2;
  const cached = world.actorGrid;
  if (!cached || cached.stamp !== `${world.tick}:${world.timeMs}`) return finalPosition;
  if (actor.alive && !isGroundEffectActor(actor)) {
    cached.grid.move(actor.id, previous, finalPosition);
  } else {
    // Dead and floor-effect actors are not solid grid entries.
    invalidateActorGrid(world);
  }
  return finalPosition;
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

/** Liang–Barsky: does segment a→b intersect the rect inflated by `inflate`? */
function segmentHitsInflatedRect(a: Vec2, b: Vec2, r: { minX: number; minY: number; maxX: number; maxY: number }, inflate: number): boolean {
  const minX = r.minX - inflate;
  const maxX = r.maxX + inflate;
  const minY = r.minY - inflate;
  const maxY = r.maxY + inflate;
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [pp, q] of [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ] as const) {
    if (pp === 0) {
      if (q < 0) return false;
    } else {
      const t = q / pp;
      if (pp < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}

/**
 * Merge overlapping SMALL rectangles (temporary-wall tiles) into bounding
 * boxes (deterministic, list order) so the corner graph stays small. Large
 * rects (court walls, pillars) are never merged — an L-shaped wall pair would
 * otherwise collapse into a giant bounding box swallowing free space (and
 * possibly the goal).
 */
function mergeSmallRects(rects: readonly Obstacle[]): { minX: number; minY: number; maxX: number; maxY: number }[] {
  const out: { minX: number; minY: number; maxX: number; maxY: number }[] = [];
  for (const r of rects) {
    const w = r.maxX - r.minX;
    const h = r.maxY - r.minY;
    if (w > 1.6 || h > 1.6) continue;
    out.push({ minX: r.minX, minY: r.minY, maxX: r.maxX, maxY: r.maxY });
  }
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        if (a.minX - 0.05 <= b.maxX && b.minX - 0.05 <= a.maxX && a.minY - 0.05 <= b.maxY && b.minY - 0.05 <= a.maxY) {
          a.minX = Math.min(a.minX, b.minX);
          a.minY = Math.min(a.minY, b.minY);
          a.maxX = Math.max(a.maxX, b.maxX);
          a.maxY = Math.max(a.maxY, b.maxY);
          out.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  return out;
}

/**
 * Path for a circle of `radius` from `from` to `to` around axis-aligned
 * rectangular obstacles, as an ordered waypoint list (excluding `from`,
 * including `to`): the `to` point itself when the straight segment is clear of
 * every obstacle inflated by the radius.
 *
 * Multi-obstacle detours need more than a single-rectangle rule (an S-curve
 * around two pillars makes a one-obstacle detour ping-pong forever), so the
 * path is planned on a visibility graph: nodes are the start, the goal and the
 * corners of relevant obstacles inflated by radius + margin (small tiled
 * blocks first merged into blobs); edges exist where the segment stays clear
 * of every RAW obstacle inflated by the radius. A* with a Euclidean heuristic;
 * ties break by node index, so the result is deterministic. When no graph path
 * exists (goal sealed inside inflated geometry), falls back to `[to]` —
 * `resolveMove` still keeps the walker honest, sliding along walls.
 */
export function navigationPath(
  obstacles: readonly Obstacle[] | undefined,
  bounds: Bounds,
  from: Vec2,
  to: Vec2,
  radius: number,
): Vec2[] {
  if (!obstacles || obstacles.length === 0) return [to];
  if (!segmentBlocked(obstacles, from, to, radius + 0.02)) return [to];

  // Relevant obstacles: those intersecting the from→to bounding box padded a
  // little (detours around pillars stay near the corridor).
  const pad = 12;
  const box = {
    minX: Math.min(from.x, to.x) - pad,
    maxX: Math.max(from.x, to.x) + pad,
    minY: Math.min(from.y, to.y) - pad,
    maxY: Math.max(from.y, to.y) + pad,
  };
  const relevant = obstacles.filter(
    (o) => o.minX - radius <= box.maxX && o.maxX + radius >= box.minX && o.minY - radius <= box.maxY && o.maxY + radius >= box.minY,
  );
  if (relevant.length === 0) return [to];

  const margin = radius + 0.45;
  const nodeRects: { minX: number; minY: number; maxX: number; maxY: number }[] = [];
  for (const r of relevant) {
    if (r.maxX - r.minX > 1.6 || r.maxY - r.minY > 1.6) nodeRects.push({ minX: r.minX, minY: r.minY, maxX: r.maxX, maxY: r.maxY });
  }
  nodeRects.push(...mergeSmallRects(relevant));

  const nodes: Vec2[] = [{ x: from.x, y: from.y }];
  for (const r of nodeRects) {
    nodes.push(
      clampToBounds({ x: r.minX - margin, y: r.minY - margin }, radius, bounds),
      clampToBounds({ x: r.maxX + margin, y: r.minY - margin }, radius, bounds),
      clampToBounds({ x: r.minX - margin, y: r.maxY + margin }, radius, bounds),
      clampToBounds({ x: r.maxX + margin, y: r.maxY + margin }, radius, bounds),
    );
  }
  const goalIdx = nodes.length;
  nodes.push({ x: to.x, y: to.y });

  const edgeInflate = Math.max(0, radius - 0.05);
  const edgeClear = (a: Vec2, b: Vec2): boolean => {
    for (const r of relevant) {
      if (segmentHitsInflatedRect(a, b, r, edgeInflate)) return false;
    }
    return true;
  };

  const n = nodes.length;
  const gScore = new Array<number>(n).fill(Infinity);
  const cameFrom = new Array<number>(n).fill(-1);
  const closed = new Array<boolean>(n).fill(false);
  const fScore = new Array<number>(n).fill(Infinity);
  gScore[0] = 0;
  fScore[0] = dist(nodes[0], to);
  while (true) {
    // Pick the lowest-f open node (ties: lowest index — deterministic).
    let cur = -1;
    let bestF = Infinity;
    for (let i = 0; i < n; i++) {
      if (!closed[i] && gScore[i] < Infinity && fScore[i] < bestF) {
        bestF = fScore[i];
        cur = i;
      }
    }
    if (cur === -1) break;
    if (cur === goalIdx) break;
    closed[cur] = true;
    for (let nb = 0; nb < n; nb++) {
      if (nb === cur || closed[nb]) continue;
      if (!edgeClear(nodes[cur], nodes[nb])) continue;
      const tentative = gScore[cur] + dist(nodes[cur], nodes[nb]);
      if (tentative < gScore[nb]) {
        gScore[nb] = tentative;
        cameFrom[nb] = cur;
        fScore[nb] = tentative + dist(nodes[nb], to);
      }
    }
  }
  if (cameFrom[goalIdx] === -1) {
    // No graph path (sealed goal): steer directly and let wall sliding work.
    return [to];
  }
  const path: Vec2[] = [];
  let cur = goalIdx;
  while (cur !== -1 && cur !== 0) {
    path.push(nodes[cur]);
    cur = cameFrom[cur];
  }
  path.reverse();
  return path.length > 0 ? path : [to];
}

/**
 * Next point to steer toward when walking from `from` to `to`: the first
 * waypoint of `navigationPath` (the goal itself when the way is clear).
 * Re-evaluated every tick; because the planned path from a point on the
 * previous path runs along that same path, the walker commits to one side of
 * every obstacle and never oscillates between detours.
 */
export function navigationPoint(
  obstacles: readonly Obstacle[] | undefined,
  bounds: Bounds,
  from: Vec2,
  to: Vec2,
  radius: number,
): Vec2 {
  return navigationPath(obstacles, bounds, from, to, radius)[0] ?? to;
}
