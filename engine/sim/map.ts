// engine/sim/map.ts
// Deterministic, DOM-free runtime for the independent 2.5D map core.
//
// The replacement session supplies this runtime explicitly. It owns terrain and
// vertical state and emits environmental events; combat and AI layers remain
// responsible for damage resolution, targeting, and navigation.

import type { Vec2 } from '../core/math.js';
import {
  isOrdinaryMapEnemy,
  mapLiquidEffect,
  mapLiquidSurface,
  mapRectContains,
  mapRectCenter,
  mapSegmentBottom,
  validateMapDefinition,
  validateMapLiquid,
} from '../core/map.js';
import type {
  MapActorState,
  MapDefinition,
  MapDebrisState,
  MapEvent,
  MapLiquidDef,
  MapRect,
  MapSegmentState,
  MapVec3,
  SerializedMap,
} from '../core/map.js';

// The import above intentionally has no runtime dependency on the legacy actor model.
// Keep the public init type here rather than coupling it to ActorDef.
export interface MapActorInit {
  id: string;
  kind: MapActorState['kind'];
  team?: MapActorState['team'];
  pos: Vec2;
  /** Feet Z; defaults to the floor, or the pit bottom for a pit. */
  z?: number;
  radius: number;
  height: number;
  alive?: boolean;
  buffed?: boolean;
  /** Explicit respawn point for a spawn that begins over a pit. */
  lastSafe?: MapVec3;
}

export interface MapRuntime {
  definition: MapDefinition;
  timeMs: number;
  tick: number;
  segments: Map<string, MapSegmentState>;
  debris: Map<string, MapDebrisState>;
  actors: Map<string, MapActorState>;
  nextDebrisIndex: number;
}

export interface MapDodgeResult {
  actorId: string;
  accepted: boolean;
  reason?: string;
  pushedActorIds: string[];
  events: MapEvent[];
}

export interface MapDebrisSpawnOptions {
  /** Bottom Z of the falling debris. Must be above its supporting floor. */
  z: number;
  hp: number;
  radius: number;
  height: number;
  /** Defaults to the segment center. */
  pos?: Vec2;
  /** Optional deterministic id; otherwise debris_<nextDebrisIndex>. */
  id?: string;
}

const EPS = 1e-7;
const SUPPORT_EPS = 1e-5;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneOptional<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : clone(value);
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function requireSegment(runtime: MapRuntime, id: string): MapSegmentState {
  const segment = runtime.segments.get(id);
  if (!segment) throw new Error(`map segment '${id}' is missing`);
  return segment;
}

function requireActor(runtime: MapRuntime, id: string): MapActorState {
  const actor = runtime.actors.get(id);
  if (!actor) throw new Error(`map actor '${id}' is missing`);
  return actor;
}

function requireDebris(runtime: MapRuntime, id: string): MapDebrisState {
  const debris = runtime.debris.get(id);
  if (!debris) throw new Error(`map debris '${id}' is missing`);
  return debris;
}

interface MapSegmentIndex {
  source: Map<string, MapSegmentState>;
  size: number;
  cellSize: number;
  cols: number;
  rows: number;
  buckets: Map<string, string[]>;
  order: Map<string, number>;
}

const segmentIndexes = new WeakMap<MapRuntime, MapSegmentIndex>();

function bucketKey(x: number, y: number): string {
  return `${x},${y}`;
}

/** Build a spatial index only for large maps; small authored maps keep the simple path. */
function rebuildSegmentIndex(runtime: MapRuntime): void {
  const segments = [...runtime.segments.values()];
  const cellSize = runtime.definition.cellSize;
  const b = runtime.definition.bounds;
  const cols = Math.max(1, Math.ceil((b.maxX - b.minX) / cellSize));
  const rows = Math.max(1, Math.ceil((b.maxY - b.minY) / cellSize));
  // Avoid pathological memory use for a tiny cellSize and a few enormous rectangles.
  if (segments.length < 64 || cols * rows > 200_000) {
    segmentIndexes.delete(runtime);
    return;
  }
  const index: MapSegmentIndex = {
    source: runtime.segments,
    size: runtime.segments.size,
    cellSize,
    cols,
    rows,
    buckets: new Map(),
    order: new Map(),
  };
  segments.forEach((segment, order) => {
    index.order.set(segment.id, order);
    const r = segment.rect;
    const minX = Math.max(0, Math.min(cols - 1, Math.floor((r.minX - b.minX) / cellSize)));
    const maxX = Math.max(0, Math.min(cols - 1, Math.ceil((r.maxX - b.minX) / cellSize) - 1));
    const minY = Math.max(0, Math.min(rows - 1, Math.floor((r.minY - b.minY) / cellSize)));
    const maxY = Math.max(0, Math.min(rows - 1, Math.ceil((r.maxY - b.minY) / cellSize) - 1));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const key = bucketKey(x, y);
        const bucket = index.buckets.get(key);
        if (bucket) bucket.push(segment.id);
        else index.buckets.set(key, [segment.id]);
      }
    }
  });
  segmentIndexes.set(runtime, index);
}

function segmentIndexFor(runtime: MapRuntime): MapSegmentIndex | undefined {
  const existing = segmentIndexes.get(runtime);
  if (existing && existing.source === runtime.segments && existing.size === runtime.segments.size) return existing;
  rebuildSegmentIndex(runtime);
  return segmentIndexes.get(runtime);
}

function segmentAt(runtime: MapRuntime, pos: Vec2): MapSegmentState | undefined {
  const index = segmentIndexFor(runtime);
  if (!index) {
    // Map insertion order is the deterministic tie-breaker for touching rectangles.
    for (const segment of runtime.segments.values()) {
      if (mapRectContains(segment.rect, pos)) return segment;
    }
    return undefined;
  }
  const b = runtime.definition.bounds;
  const x = Math.floor((pos.x - b.minX) / index.cellSize);
  const y = Math.floor((pos.y - b.minY) / index.cellSize);
  const localX = (pos.x - b.minX) / index.cellSize - x;
  const localY = (pos.y - b.minY) / index.cellSize - y;
  const onXEdge = localX <= 1e-7 || localX >= 1 - 1e-7;
  const onYEdge = localY <= 1e-7 || localY >= 1 - 1e-7;
  let best: MapSegmentState | undefined;
  let bestOrder = Infinity;
  // A containing rectangle is inserted into every bucket it overlaps. Away from
  // an edge only the current bucket is needed; at an inclusive edge inspect the
  // neighbours and retain the original insertion-order tie-breaker.
  for (let dy = onYEdge ? -1 : 0; dy <= (onYEdge ? 1 : 0); dy++) {
    for (let dx = onXEdge ? -1 : 0; dx <= (onXEdge ? 1 : 0); dx++) {
      const ids = index.buckets.get(bucketKey(x + dx, y + dy));
      for (const id of ids ?? []) {
        const order = index.order.get(id) ?? Infinity;
        if (order >= bestOrder) continue;
        const segment = runtime.segments.get(id);
        if (segment && mapRectContains(segment.rect, pos)) {
          best = segment;
          bestOrder = order;
        }
      }
    }
  }
  return best;
}

function clampPoint(runtime: MapRuntime, point: Vec2, radius: number): Vec2 {
  const b = runtime.definition.bounds;
  const minX = b.minX + radius;
  const maxX = b.maxX - radius;
  const minY = b.minY + radius;
  const maxY = b.maxY - radius;
  return {
    x: minX > maxX ? (b.minX + b.maxX) / 2 : Math.min(maxX, Math.max(minX, point.x)),
    y: minY > maxY ? (b.minY + b.maxY) / 2 : Math.min(maxY, Math.max(minY, point.y)),
  };
}

function debrisOverlapsBody(
  debris: MapDebrisState,
  pos: MapVec3,
  radius: number,
  height: number,
): boolean {
  if (debris.phase !== 'blocking') return false;
  const horizontal = Math.hypot(pos.x - debris.pos.x, pos.y - debris.pos.y);
  if (horizontal >= debris.radius + radius - EPS) return false;
  const actorTop = pos.z + height;
  const debrisTop = debris.z + debris.height;
  return pos.z < debrisTop - EPS && actorTop > debris.z + EPS;
}

function positionBlockedByDebris(
  runtime: MapRuntime,
  actor: MapActorState,
  pos: MapVec3,
): boolean {
  for (const debris of runtime.debris.values()) {
    if (debrisOverlapsBody(debris, pos, actor.radius, actor.height)) return true;
  }
  return false;
}

function rectsOverlap(a: MapRect, b: MapRect): boolean {
  return a.minX < b.maxX - EPS && a.maxX > b.minX + EPS
    && a.minY < b.maxY - EPS && a.maxY > b.minY + EPS;
}

/** Return only segments that can intersect a query rectangle, using the same index as segmentAt. */
function overlappingSegments(runtime: MapRuntime, rect: MapRect): MapSegmentState[] {
  const index = segmentIndexFor(runtime);
  if (!index) {
    return [...runtime.segments.values()].filter((segment) => rectsOverlap(segment.rect, rect));
  }
  const b = runtime.definition.bounds;
  const minBucketX = Math.max(0, Math.min(index.cols - 1, Math.floor((rect.minX - b.minX) / index.cellSize)));
  const maxBucketX = Math.max(0, Math.min(index.cols - 1, Math.ceil((rect.maxX - b.minX) / index.cellSize) - 1));
  const minBucketY = Math.max(0, Math.min(index.rows - 1, Math.floor((rect.minY - b.minY) / index.cellSize)));
  const maxBucketY = Math.max(0, Math.min(index.rows - 1, Math.ceil((rect.maxY - b.minY) / index.cellSize) - 1));
  const ids = new Set<string>();
  for (let y = minBucketY; y <= maxBucketY; y += 1) {
    for (let x = minBucketX; x <= maxBucketX; x += 1) {
      for (const id of index.buckets.get(bucketKey(x, y)) ?? []) ids.add(id);
    }
  }
  const result: MapSegmentState[] = [];
  for (const id of ids) {
    const segment = runtime.segments.get(id);
    if (segment && rectsOverlap(segment.rect, rect)) result.push(segment);
  }
  return result;
}

/**
 * Check the complete body footprint, including across touching floor cells. A
 * large boss must not be stranded merely because one authored cell is smaller
 * than its radius; conversely, a pit or an uncovered gap below any part of the
 * body still makes the candidate unsafe.
 */
function bodySupportedByFloor(
  runtime: MapRuntime,
  segment: MapSegmentState,
  body: MapRect,
): boolean {
  const nearby = overlappingSegments(runtime, body);
  if (nearby.some((candidate) => candidate.kind !== 'floor'
    || Math.abs(candidate.elevation - segment.elevation) > SUPPORT_EPS)) return false;

  // Segments are non-overlapping by definition. Split the body at their vertical
  // edges, then verify that each vertical slab is covered by floor intervals.
  const xs = [body.minX, body.maxX];
  for (const candidate of nearby) {
    if (candidate.rect.minX > body.minX && candidate.rect.minX < body.maxX) xs.push(candidate.rect.minX);
    if (candidate.rect.maxX > body.minX && candidate.rect.maxX < body.maxX) xs.push(candidate.rect.maxX);
  }
  xs.sort((a, b) => a - b);
  for (let i = 0; i + 1 < xs.length; i += 1) {
    const minX = xs[i];
    const maxX = xs[i + 1];
    if (maxX - minX <= EPS) continue;
    const intervals = nearby
      .filter((candidate) => candidate.rect.minX <= minX + EPS && candidate.rect.maxX >= maxX - EPS)
      .map((candidate) => ({
        minY: Math.max(body.minY, candidate.rect.minY),
        maxY: Math.min(body.maxY, candidate.rect.maxY),
      }))
      .filter((interval) => interval.maxY > interval.minY + EPS)
      .sort((a, b) => a.minY - b.minY);
    let coveredTo = body.minY;
    for (const interval of intervals) {
      if (interval.minY > coveredTo + EPS) return false;
      coveredTo = Math.max(coveredTo, interval.maxY);
    }
    if (coveredTo < body.maxY - EPS) return false;
  }
  return true;
}

function safePosition(
  runtime: MapRuntime,
  actor: MapActorState,
  segment: MapSegmentState | undefined,
  pos: MapVec3,
  requireClearance = false,
): boolean {
  if (!segment || segment.kind !== 'floor') return false;
  // Last-safe recording additionally requires clearance from a pit/rim: a centre
  // exactly on a lip would immediately fall back into the liquid. Respawn fallback
  // may use a narrow floor that exactly fits the body.
  const clearance = actor.radius + (requireClearance ? SUPPORT_EPS : 0);
  const r = segment.rect;
  // Keep the common single-segment case allocation-free. The union check below
  // is only needed when a large body or a cell boundary crosses segments.
  const insideOneSegment = requireClearance
    ? pos.x - clearance > r.minX && pos.x + clearance < r.maxX
      && pos.y - clearance > r.minY && pos.y + clearance < r.maxY
    : pos.x - clearance >= r.minX - EPS && pos.x + clearance <= r.maxX + EPS
      && pos.y - clearance >= r.minY - EPS && pos.y + clearance <= r.maxY + EPS;
  if (insideOneSegment) return !positionBlockedByDebris(runtime, actor, pos);
  const body = {
    minX: pos.x - clearance,
    minY: pos.y - clearance,
    maxX: pos.x + clearance,
    maxY: pos.y + clearance,
  };
  const bounds = runtime.definition.bounds;
  if (body.minX < bounds.minX - EPS || body.minY < bounds.minY - EPS
    || body.maxX > bounds.maxX + EPS || body.maxY > bounds.maxY + EPS) return false;
  return bodySupportedByFloor(runtime, segment, body)
    && !positionBlockedByDebris(runtime, actor, { ...pos, z: segment.elevation });
}

function updateLastSafe(runtime: MapRuntime, actor: MapActorState, segment: MapSegmentState | undefined): void {
  if (!actor.grounded || !segment || segment.kind !== 'floor') return;
  const pos = { x: actor.pos.x, y: actor.pos.y, z: segment.elevation };
  if (safePosition(runtime, actor, segment, pos, true)) actor.lastSafe = pos;
}

function clearVerticalMotion(actor: MapActorState): void {
  actor.vel = { x: 0, y: 0 };
  actor.vz = 0;
  actor.grounded = false;
  delete actor.groundSegmentId;
  actor.dodge = undefined;
  actor.knockback = undefined;
}

function landActor(
  runtime: MapRuntime,
  actor: MapActorState,
  segment: MapSegmentState,
  events: MapEvent[],
): void {
  actor.pos.z = segment.elevation;
  actor.vz = 0;
  actor.vel = { x: 0, y: 0 };
  actor.grounded = true;
  actor.groundSegmentId = segment.id;
  actor.lastGroundedAtMs = runtime.timeMs;
  actor.coyoteUsed = false;
  delete actor.liquidContact;
  updateLastSafe(runtime, actor, segment);
  events.push({ kind: 'actorLanded', actorId: actor.id, segmentId: segment.id, z: segment.elevation });
}

function killActor(
  runtime: MapRuntime,
  actor: MapActorState,
  cause: 'liquid' | 'fall',
  events: MapEvent[],
  liquidKind?: string,
): void {
  if (!actor.alive) return;
  actor.alive = false;
  clearVerticalMotion(actor);
  delete actor.liquidContact;
  events.push({ kind: 'actorDied', actorId: actor.id, cause, ...(liquidKind !== undefined ? { liquidKind } : {}) });
}

function applySegmentElevation(
  runtime: MapRuntime,
  segment: MapSegmentState,
  elevation: number,
  events: MapEvent[],
  emit: boolean,
): void {
  const previous = segment.elevation;
  segment.elevation = elevation;
  if (segment.kind === 'floor') {
    for (const actor of runtime.actors.values()) {
      if (!actor.grounded || actor.groundSegmentId !== segment.id) continue;
      // A grounded body is carried by an independently moving floor segment.
      actor.pos.z = elevation;
      actor.vz = 0;
      actor.lastGroundedAtMs = runtime.timeMs;
      updateLastSafe(runtime, actor, segment);
    }
  }
  if (emit && Math.abs(previous - elevation) > EPS) {
    events.push({ kind: 'segmentMoved', segmentId: segment.id, elevation });
  }
}

/** Construct an isolated map runtime. The input definition is never aliased. */
export function createMap(definition: MapDefinition): MapRuntime {
  const errors = validateMapDefinition(definition);
  if (errors.length > 0) throw new Error(`invalid map definition: ${errors.join('; ')}`);
  const def = clone(definition);
  const segments = new Map<string, MapSegmentState>();
  for (const raw of def.segments) {
    const kind = raw.kind ?? 'floor';
    const segment: MapSegmentState = {
      ...raw,
      kind,
      elevation: raw.elevation,
      baseElevation: raw.elevation,
      pitDepth: kind === 'pit' ? raw.pitDepth! : 0,
      collapsed: kind === 'pit',
      liquid: cloneOptional(raw.liquid),
      motion: undefined,
    };
    segments.set(segment.id, segment);
  }
  const runtime: MapRuntime = {
    definition: def,
    timeMs: 0,
    tick: 0,
    segments,
    debris: new Map(),
    actors: new Map(),
    nextDebrisIndex: 0,
  };
  rebuildSegmentIndex(runtime);
  return runtime;
}

/**
 * Add a vertical body without importing the legacy Actor type. When `target` is
 * supplied, the canonical actor object itself is initialized and registered; no
 * temporary body or per-frame synchronization layer is created.
 */
export function addMapActor(runtime: MapRuntime, init: MapActorInit, target?: MapActorState): MapActorState {
  if (typeof init.id !== 'string' || init.id.length === 0) throw new Error('addMapActor: id must be non-empty');
  if (runtime.actors.has(init.id)) throw new Error(`addMapActor: duplicate actor id '${init.id}'`);
  if (!finite(init.pos.x) || !finite(init.pos.y)) throw new Error('addMapActor: pos must be finite');
  if (!finite(init.radius) || init.radius <= 0) throw new Error('addMapActor: radius must be > 0');
  if (!finite(init.height) || init.height <= 0) throw new Error('addMapActor: height must be > 0');
  if (init.z !== undefined && !finite(init.z)) throw new Error('addMapActor: z must be finite');
  const segment = segmentAt(runtime, init.pos);
  const floorZ = segment?.kind === 'floor' ? segment.elevation : undefined;
  const z = init.z ?? floorZ ?? (segment ? mapSegmentBottom(segment) : 0);
  const grounded = floorZ !== undefined && Math.abs(z - floorZ) <= SUPPORT_EPS;
  const actor = target ?? ({} as MapActorState);
  actor.id = init.id;
  actor.kind = init.kind;
  actor.team = init.team;
  actor.pos = { x: init.pos.x, y: init.pos.y, z };
  actor.vel = { x: 0, y: 0 };
  actor.vz = 0;
  actor.radius = init.radius;
  actor.height = init.height;
  actor.alive = init.alive ?? true;
  actor.grounded = grounded;
  actor.lastGroundedAtMs = grounded ? runtime.timeMs : null;
  actor.lastSafe = init.lastSafe ? clone(init.lastSafe) : null;
  actor.buffed = init.buffed === true;
  actor.dodgeCooldownUntilMs = 0;
  actor.coyoteUsed = false;
  if (grounded && segment) actor.groundSegmentId = segment.id;
  else delete actor.groundSegmentId;
  delete actor.dodge;
  delete actor.knockback;
  delete actor.liquidContact;
  if (grounded && segment) updateLastSafe(runtime, actor, segment);
  runtime.actors.set(actor.id, actor);
  return actor;
}

/** True for a canonical actor shared by World.actors and MapRuntime.actors. */
export function isMapActorState(value: unknown): value is MapActorState {
  if (typeof value !== 'object' || value === null) return false;
  const actor = value as Partial<MapActorState>;
  return typeof actor.id === 'string'
    && typeof actor.pos === 'object' && actor.pos !== null
    && finite(actor.pos.x) && finite(actor.pos.y) && finite(actor.pos.z)
    && typeof actor.grounded === 'boolean' && finite(actor.vz)
    && Object.prototype.hasOwnProperty.call(actor, 'lastGroundedAtMs');
}

/**
 * Register a complete canonical actor after deserialization. This function never
 * copies vertical state into another object; the actor and map entry are identical.
 */
export function restoreMapActorState(runtime: MapRuntime, actor: MapActorState): MapActorState {
  const candidate: unknown = actor;
  if (!isMapActorState(candidate)) throw new Error(`restoreMapActorState: actor '${actor.id}' has incomplete vertical state`);
  if (!finite(actor.radius) || actor.radius <= 0 || !finite(actor.height) || actor.height <= 0) {
    throw new Error(`restoreMapActorState: actor '${actor.id}' has invalid body dimensions`);
  }
  if (runtime.actors.has(actor.id) && runtime.actors.get(actor.id) !== actor) {
    throw new Error(`restoreMapActorState: duplicate actor id '${actor.id}'`);
  }
  runtime.actors.set(actor.id, actor);
  return actor;
}

export function getMapSegmentAt(runtime: MapRuntime, pos: Vec2): MapSegmentState | undefined {
  return segmentAt(runtime, pos);
}

/** Start or immediately apply an independent rim/floor elevation change. */
export function setMapSegmentElevation(
  runtime: MapRuntime,
  segmentId: string,
  targetElevation: number,
  durationMs = 0,
): MapEvent[] {
  if (!finite(targetElevation)) throw new Error('setMapSegmentElevation: target must be finite');
  if (!finite(durationMs) || durationMs < 0) throw new Error('setMapSegmentElevation: duration must be >= 0');
  const segment = requireSegment(runtime, segmentId);
  const from = segment.elevation;
  if (durationMs === 0 || Math.abs(targetElevation - from) <= EPS) {
    segment.motion = undefined;
    const events: MapEvent[] = [];
    applySegmentElevation(runtime, segment, targetElevation, events, true);
    return events;
  }
  segment.motion = {
    fromElevation: from,
    toElevation: targetElevation,
    startedAtMs: runtime.timeMs,
    durationMs,
  };
  return [{ kind: 'segmentMoveStarted', segmentId, fromElevation: from, toElevation: targetElevation, durationMs }];
}

/**
 * Collapse a floor into a pit immediately. Boss telegraphs can schedule this command;
 * the core does not know about boss casts or alter legacy boss pits.
 */
export function collapseMapSegment(
  runtime: MapRuntime,
  segmentId: string,
  options: { pitDepth: number; liquid?: MapLiquidDef },
): MapEvent[] {
  if (!finite(options.pitDepth) || options.pitDepth <= 0) throw new Error('collapseMapSegment: pitDepth must be > 0');
  const segment = requireSegment(runtime, segmentId);
  if (segment.kind === 'pit') return [];
  if (options.liquid) {
    const liquidErrors = validateMapLiquid(options.liquid, options.pitDepth);
    if (liquidErrors.length > 0) throw new Error(`collapseMapSegment: ${liquidErrors.join('; ')}`);
  }
  segment.kind = 'pit';
  segment.collapsed = true;
  segment.pitDepth = options.pitDepth;
  segment.motion = undefined;
  segment.liquid = cloneOptional(options.liquid);
  for (const actor of runtime.actors.values()) {
    if (!actor.grounded || actor.groundSegmentId !== segment.id) continue;
    actor.grounded = false;
    delete actor.groundSegmentId;
    actor.vz = 0;
    actor.lastGroundedAtMs = runtime.timeMs;
    actor.coyoteUsed = false;
  }
  return [{ kind: 'segmentCollapsed', segmentId, pitDepth: options.pitDepth }];
}

export function restoreMapSegment(runtime: MapRuntime, segmentId: string): MapEvent[] {
  const segment = requireSegment(runtime, segmentId);
  if (segment.kind === 'floor') return [];
  segment.kind = 'floor';
  segment.collapsed = false;
  segment.pitDepth = 0;
  segment.motion = undefined;
  segment.liquid = undefined;
  return [{ kind: 'segmentRestored', segmentId }];
}

export function setMapSegmentLiquid(
  runtime: MapRuntime,
  segmentId: string,
  liquid: MapLiquidDef | null,
): MapEvent[] {
  const segment = requireSegment(runtime, segmentId);
  if (segment.kind !== 'pit') throw new Error('setMapSegmentLiquid: liquid requires a pit segment');
  if (liquid) {
    const liquidErrors = validateMapLiquid(liquid, segment.pitDepth);
    if (liquidErrors.length > 0) throw new Error(`setMapSegmentLiquid: ${liquidErrors.join('; ')}`);
  }
  segment.liquid = cloneOptional(liquid ?? undefined);
  return [{ kind: 'liquidChanged', segmentId, liquidKind: liquid?.kind ?? null }];
}

export function spawnMapDebris(
  runtime: MapRuntime,
  segmentId: string,
  options: MapDebrisSpawnOptions,
): { debris: MapDebrisState; events: MapEvent[] } {
  const segment = requireSegment(runtime, segmentId);
  if (!finite(options.z) || !finite(options.hp) || options.hp <= 0
    || !finite(options.radius) || options.radius <= 0
    || !finite(options.height) || options.height <= 0) {
    throw new Error('spawnMapDebris: invalid z/hp/radius/height');
  }
  const floorZ = segment.kind === 'floor' ? segment.elevation : mapSegmentBottom(segment);
  if (options.z <= floorZ + EPS) throw new Error('spawnMapDebris: z must be above the supporting floor');
  const pos = options.pos ? { ...options.pos } : mapRectCenter(segment.rect);
  if (!finite(pos.x) || !finite(pos.y) || !mapRectContains(segment.rect, pos)) {
    throw new Error('spawnMapDebris: pos must be finite and inside the segment');
  }
  let id = options.id;
  if (id !== undefined && id.length === 0) throw new Error('spawnMapDebris: id must be non-empty');
  if (id === undefined) {
    do {
      id = `debris_${runtime.nextDebrisIndex++}`;
    } while (runtime.debris.has(id));
  }
  if (runtime.debris.has(id)) throw new Error(`spawnMapDebris: duplicate debris id '${id}'`);
  const debris: MapDebrisState = {
    id,
    segmentId,
    pos,
    phase: 'falling',
    z: options.z,
    vz: 0,
    hp: options.hp,
    maxHp: options.hp,
    radius: options.radius,
    height: options.height,
    spawnedAtMs: runtime.timeMs,
  };
  runtime.debris.set(id, debris);
  return { debris, events: [{ kind: 'debrisSpawned', debrisId: id, segmentId }] };
}

export function damageMapDebris(runtime: MapRuntime, debrisId: string, amount: number): MapEvent[] {
  if (!finite(amount) || amount <= 0) throw new Error('damageMapDebris: amount must be > 0');
  const debris = requireDebris(runtime, debrisId);
  if (debris.phase === 'destroyed') return [];
  debris.hp = Math.max(0, debris.hp - amount);
  if (debris.hp <= 0) {
    debris.phase = 'destroyed';
    debris.destroyedAtMs = runtime.timeMs;
    return [
      { kind: 'debrisDamaged', debrisId, hp: 0 },
      { kind: 'debrisDestroyed', debrisId, segmentId: debris.segmentId },
    ];
  }
  return [{ kind: 'debrisDamaged', debrisId, hp: debris.hp }];
}

/** Resolve a horizontal move against active debris and floor rims; pits never act as walls. */
function resolveHorizontal(runtime: MapRuntime, actor: MapActorState, to: Vec2): Vec2 {
  const from = { x: actor.pos.x, y: actor.pos.y };
  const desired = clampPoint(runtime, to, actor.radius);
  const canOccupy = (p: Vec2): boolean => {
    const segment = segmentAt(runtime, p);
    // A floor is a solid platform, not a one-way landing plane. Once a body has
    // fallen below its rim, horizontal input must not carry it through the side
    // and leave it falling forever beneath the floor. Pits deliberately remain
    // open so walking off an edge starts the normal gravity/liquid path.
    if (segment?.kind === 'floor' && actor.pos.z < segment.elevation - EPS) return false;
    return !positionBlockedByDebris(runtime, actor, { x: p.x, y: p.y, z: actor.pos.z });
  };
  if (canOccupy(desired)) return desired;
  // Try one-axis sliding before stopping, without tunnelling through debris or
  // through the side of a higher floor.
  const xOnly = { x: desired.x, y: from.y };
  if (canOccupy(xOnly)) return xOnly;
  const yOnly = { x: from.x, y: desired.y };
  if (canOccupy(yOnly)) return yOnly;
  return from;
}

/**
 * Pure map-side horizontal resolution for callers that need a query without
 * committing movement. Inactive/dodge/knockback bodies keep their current position;
 * support, gravity, liquid and events remain the tick runtime's responsibility.
 */
export function resolveMapActorPosition(runtime: MapRuntime, actorId: string, to: Vec2): Vec2 {
  const actor = requireActor(runtime, actorId);
  if (!actor.alive || actor.dodge || actor.knockback || !finite(to.x) || !finite(to.y)) {
    return { x: actor.pos.x, y: actor.pos.y };
  }
  return resolveHorizontal(runtime, actor, to);
}

/** Refresh grounded state after external movement or a terrain command. */
function refreshActorSupport(runtime: MapRuntime, actor: MapActorState, events: MapEvent[]): void {
  const segment = segmentAt(runtime, actor.pos);
  if (actor.liquidContact) {
    const contactSegment = actor.liquidContact.segmentId === segment?.id ? segment : undefined;
    const surface = contactSegment ? mapLiquidSurface(contactSegment) : null;
    if (surface === null || actor.pos.z > surface + EPS
      || contactSegment?.liquid?.kind !== actor.liquidContact.liquidKind) {
      delete actor.liquidContact;
    }
  }
  if (!actor.grounded) return;
  const floorZ = segment?.kind === 'floor' ? segment.elevation : undefined;
  if (floorZ === undefined || Math.abs(actor.pos.z - floorZ) > SUPPORT_EPS) {
    actor.grounded = false;
    delete actor.groundSegmentId;
    actor.vz = 0;
    if (actor.lastGroundedAtMs === null) actor.lastGroundedAtMs = runtime.timeMs;
    return;
  }
  actor.pos.z = floorZ;
  actor.groundSegmentId = segment!.id;
  actor.vz = 0;
  actor.lastGroundedAtMs = runtime.timeMs;
  updateLastSafe(runtime, actor, segment);
  // Keep the parameter meaningful for callers that want support refreshes to be
  // event-producing in the future without changing the current no-event contract.
  void events;
}

/** Move a body through the core's horizontal query layer, not through legacy collision. */
export function moveMapActor(runtime: MapRuntime, actorId: string, to: Vec2): boolean {
  const actor = requireActor(runtime, actorId);
  if (!actor.alive || actor.dodge || actor.knockback || !finite(to.x) || !finite(to.y)) return false;
  const resolved = resolveHorizontal(runtime, actor, to);
  actor.pos.x = resolved.x;
  actor.pos.y = resolved.y;
  actor.vel = { x: 0, y: 0 };
  refreshActorSupport(runtime, actor, []);
  return true;
}

function tickKnockback(runtime: MapRuntime, actor: MapActorState, dtMs: number): void {
  const knockback = actor.knockback;
  if (!knockback) return;
  const travel = Math.min(knockback.distanceRemaining, knockback.speed * dtMs / 1000);
  if (travel <= EPS) {
    delete actor.knockback;
    actor.vel = { x: 0, y: 0 };
    return;
  }
  const from = { x: actor.pos.x, y: actor.pos.y };
  const desired = {
    x: from.x + knockback.direction.x * travel,
    y: from.y + knockback.direction.y * travel,
  };
  const resolved = resolveHorizontal(runtime, actor, desired);
  const actual = Math.hypot(resolved.x - from.x, resolved.y - from.y);
  actor.pos.x = resolved.x;
  actor.pos.y = resolved.y;
  actor.vel = { x: (resolved.x - from.x) / (dtMs / 1000), y: (resolved.y - from.y) / (dtMs / 1000) };
  knockback.distanceRemaining = Math.max(0, knockback.distanceRemaining - actual);
  if (actual + EPS < travel || knockback.distanceRemaining <= EPS) {
    delete actor.knockback;
    actor.vel = { x: 0, y: 0 };
  }
}

function tickDodge(runtime: MapRuntime, actor: MapActorState, events: MapEvent[]): void {
  const dodge = actor.dodge;
  if (!dodge) return;
  const t = Math.max(0, Math.min(1, (runtime.timeMs - dodge.startedAtMs) / dodge.durationMs));
  const targetSegment = segmentAt(runtime, dodge.end);
  const endZ = targetSegment?.kind === 'floor' ? targetSegment.elevation : dodge.start.z;
  const next = {
    x: dodge.start.x + (dodge.end.x - dodge.start.x) * t,
    y: dodge.start.y + (dodge.end.y - dodge.start.y) * t,
  };
  const nextBody = {
    x: next.x,
    y: next.y,
    z: dodge.start.z + (endZ - dodge.start.z) * t + dodge.arcHeight * Math.sin(Math.PI * t),
  };
  if (positionBlockedByDebris(runtime, actor, nextBody)) {
    actor.dodge = undefined;
    actor.grounded = false;
    delete actor.groundSegmentId;
    actor.vz = 0;
    actor.vel = { x: 0, y: 0 };
    events.push({ kind: 'dodgeEnded', actorId: actor.id });
    return;
  }
  actor.pos = nextBody;
  actor.grounded = false;
  delete actor.groundSegmentId;
  actor.vz = 0;
  actor.coyoteUsed = true;
  actor.vel = {
    x: (dodge.end.x - dodge.start.x) / (dodge.durationMs / 1000),
    y: (dodge.end.y - dodge.start.y) / (dodge.durationMs / 1000),
  };
  if (t < 1) return;

  actor.dodge = undefined;
  actor.pos = { x: dodge.end.x, y: dodge.end.y, z: endZ };
  actor.vel = { x: 0, y: 0 };
  events.push({ kind: 'dodgeEnded', actorId: actor.id });
  const landingSegment = segmentAt(runtime, actor.pos);
  if (landingSegment?.kind === 'floor'
    && !positionBlockedByDebris(runtime, actor, actor.pos)) {
    landActor(runtime, actor, landingSegment, events);
  } else {
    actor.grounded = false;
    delete actor.groundSegmentId;
    actor.coyoteUsed = true;
  }
}

/** Find a still-safe floor point, including when the old safe segment collapsed. */
function findSafeRespawn(runtime: MapRuntime, actor: MapActorState): MapVec3 | undefined {
  const valid = (point: MapVec3, requireClearance = false): MapVec3 | undefined => {
    const segment = segmentAt(runtime, point);
    if (!segment || segment.kind !== 'floor' || !safePosition(runtime, actor, segment, point, requireClearance)) return undefined;
    return { x: point.x, y: point.y, z: segment.elevation };
  };
  if (actor.lastSafe) {
    const current = valid(actor.lastSafe, true);
    if (current) return current;
  }

  let best: MapVec3 | undefined;
  let bestDistance = Infinity;
  for (const segment of runtime.segments.values()) {
    if (segment.kind !== 'floor') continue;
    const center = mapRectCenter(segment.rect);
    const insetX = (segment.rect.maxX - segment.rect.minX) * 0.1;
    const insetY = (segment.rect.maxY - segment.rect.minY) * 0.1;
    const candidates: Vec2[] = [
      center,
      { x: segment.rect.minX + insetX, y: segment.rect.minY + insetY },
      { x: segment.rect.maxX - insetX, y: segment.rect.minY + insetY },
      { x: segment.rect.minX + insetX, y: segment.rect.maxY - insetY },
      { x: segment.rect.maxX - insetX, y: segment.rect.maxY - insetY },
    ];
    for (const candidate of candidates) {
      const point = valid({ x: candidate.x, y: candidate.y, z: segment.elevation });
      if (!point) continue;
      const distance = Math.hypot(point.x - actor.pos.x, point.y - actor.pos.y);
      if (distance < bestDistance - EPS) {
        best = point;
        bestDistance = distance;
      }
    }
  }
  if (best) actor.lastSafe = clone(best);
  return best ? clone(best) : undefined;
}

function respawnActor(
  runtime: MapRuntime,
  actor: MapActorState,
  events: MapEvent[],
  respawnPoint?: MapVec3,
): MapVec3 | undefined {
  const to = respawnPoint ? clone(respawnPoint) : findSafeRespawn(runtime, actor);
  if (!to) return undefined;
  const from = clone(actor.pos);
  actor.pos = clone(to);
  actor.lastSafe = clone(to);
  clearVerticalMotion(actor);
  delete actor.liquidContact;
  actor.coyoteUsed = false;
  const segment = segmentAt(runtime, actor.pos);
  if (segment?.kind === 'floor' && safePosition(runtime, actor, segment, actor.pos)) {
    actor.pos.z = segment.elevation;
    actor.grounded = true;
    actor.groundSegmentId = segment.id;
    actor.lastGroundedAtMs = runtime.timeMs;
    actor.lastSafe = clone(actor.pos);
  } else {
    actor.lastGroundedAtMs = null;
  }
  events.push({ kind: 'actorRespawned', actorId: actor.id, from, to: clone(actor.pos) });
  return clone(actor.pos);
}

function handleLiquid(
  runtime: MapRuntime,
  actor: MapActorState,
  segment: MapSegmentState,
  events: MapEvent[],
): boolean {
  const surface = mapLiquidSurface(segment);
  if (surface === null || !segment.liquid || actor.pos.z > surface + EPS) return false;
  if (actor.liquidContact?.segmentId === segment.id
    && actor.liquidContact.liquidKind === segment.liquid.kind) return true;
  actor.liquidContact = { segmentId: segment.id, liquidKind: segment.liquid.kind };
  const effect = mapLiquidEffect(segment.liquid);
  if (effect === 'damage_respawn') {
    const respawn = findSafeRespawn(runtime, actor);
    events.push({
      kind: 'actorLiquid',
      actorId: actor.id,
      segmentId: segment.id,
      liquidKind: segment.liquid.kind,
      effect,
      damage: { amount: segment.liquid.damage!, damageType: segment.liquid.damageType! },
      ...(respawn ? { respawn } : {}),
    });
    respawnActor(runtime, actor, events, respawn);
  } else {
    events.push({
      kind: 'actorLiquid',
      actorId: actor.id,
      segmentId: segment.id,
      liquidKind: segment.liquid.kind,
      effect,
    });
    actor.pos.z = surface;
    killActor(runtime, actor, 'liquid', events, segment.liquid.kind);
  }
  return true;
}

function tickActor(runtime: MapRuntime, actor: MapActorState, dtMs: number, events: MapEvent[]): void {
  if (!actor.alive) return;
  refreshActorSupport(runtime, actor, events);
  if (actor.dodge) {
    tickDodge(runtime, actor, events);
    return;
  }
  if (actor.knockback) tickKnockback(runtime, actor, dtMs);
  refreshActorSupport(runtime, actor, events);
  if (actor.grounded) return;

  const previousZ = actor.pos.z;
  actor.vz -= runtime.definition.physics.gravity * dtMs / 1000;
  actor.pos.z += actor.vz * dtMs / 1000;
  const segment = segmentAt(runtime, actor.pos);
  if (segment?.kind === 'floor') {
    const floorZ = segment.elevation;
    if (previousZ >= floorZ - EPS && actor.pos.z <= floorZ + EPS && actor.vz <= 0) {
      landActor(runtime, actor, segment, events);
    }
    return;
  }
  if (segment?.kind === 'pit') {
    if (segment.liquid && mapLiquidSurface(segment) !== null) {
      handleLiquid(runtime, actor, segment, events);
      return;
    }
    const bottom = mapSegmentBottom(segment);
    if (actor.pos.z <= bottom + EPS) {
      actor.pos.z = bottom;
      killActor(runtime, actor, 'fall', events);
    }
  }
}

function tickSegments(runtime: MapRuntime, events: MapEvent[]): void {
  for (const segment of runtime.segments.values()) {
    const motion = segment.motion;
    if (!motion) continue;
    const t = Math.max(0, Math.min(1, (runtime.timeMs - motion.startedAtMs) / motion.durationMs));
    const elevation = motion.fromElevation + (motion.toElevation - motion.fromElevation) * t;
    applySegmentElevation(runtime, segment, elevation, events, false);
    if (t >= 1) {
      segment.motion = undefined;
      events.push({ kind: 'segmentMoved', segmentId: segment.id, elevation: segment.elevation });
    }
  }
}

function tickDebris(runtime: MapRuntime, dtMs: number, events: MapEvent[]): void {
  for (const debris of runtime.debris.values()) {
    if (debris.phase === 'destroyed') continue;
    const segment = requireSegment(runtime, debris.segmentId);
    const floorZ = segment.kind === 'floor' ? segment.elevation : mapSegmentBottom(segment);
    if (debris.phase === 'blocking') {
      if (debris.z > floorZ + SUPPORT_EPS) {
        debris.phase = 'falling';
        debris.vz = 0;
      } else {
        debris.z = floorZ;
      }
      continue;
    }
    debris.vz -= runtime.definition.physics.gravity * dtMs / 1000;
    debris.z += debris.vz * dtMs / 1000;
    if (debris.z <= floorZ + EPS) {
      debris.z = floorZ;
      debris.vz = 0;
      debris.phase = 'blocking';
      debris.landedAtMs = runtime.timeMs;
      events.push({ kind: 'debrisLanded', debrisId: debris.id, segmentId: segment.id, z: floorZ });
    }
  }
}

/** Push eligible ordinary enemies in the dodge's forward capsule. */
function pushDodgeTargets(runtime: MapRuntime, source: MapActorState, events: MapEvent[]): string[] {
  const dodge = source.dodge;
  if (!dodge || source.kind !== 'player') return [];
  const pushed: string[] = [];
  const distance = runtime.definition.physics.dodgeDistance;
  const durationMs = runtime.definition.physics.dodgeDurationMs;
  for (const target of runtime.actors.values()) {
    if (target.id === source.id || !isOrdinaryMapEnemy(target)) continue;
    const dx = target.pos.x - source.pos.x;
    const dy = target.pos.y - source.pos.y;
    const along = dx * dodge.direction.x + dy * dodge.direction.y;
    const lateral = Math.abs(dx * dodge.direction.y - dy * dodge.direction.x);
    const forwardLimit = distance + target.radius;
    const lateralLimit = source.radius + target.radius + runtime.definition.cellSize * 0.25;
    if (along < -EPS || along > forwardLimit || lateral > lateralLimit) continue;
    target.knockback = {
      direction: { ...dodge.direction },
      speed: distance / (durationMs / 1000),
      distanceRemaining: distance,
      sourceId: source.id,
    };
    pushed.push(target.id);
    events.push({
      kind: 'dodgePush', sourceId: source.id, targetId: target.id,
      direction: { ...dodge.direction }, distance,
    });
  }
  return pushed;
}

/**
 * Request the existing-button-style dodge in the new core. No separate jump command
 * is introduced. A recent floor exit may use coyote time; the dodge then carries the
 * body over a pit and lands on the destination floor when one exists.
 */
export function requestMapDodge(
  runtime: MapRuntime,
  actorId: string,
  direction: Vec2,
): MapDodgeResult {
  const actor = runtime.actors.get(actorId);
  const reject = (reason: string): MapDodgeResult => ({
    actorId, accepted: false, reason, pushedActorIds: [], events: [],
  });
  if (!actor) return reject(`actor '${actorId}' is missing`);
  if (!actor.alive) return reject('actor is dead');
  if (actor.dodge) return reject('dodge already active');
  if (!finite(direction.x) || !finite(direction.y)) return reject('dodge requires a finite direction');
  const length = Math.hypot(direction.x, direction.y);
  if (length <= EPS) return reject('dodge requires a nonzero direction');
  const now = runtime.timeMs;
  if (actor.dodgeCooldownUntilMs > now + EPS) return reject('dodge is on cooldown');
  refreshActorSupport(runtime, actor, []);
  const grounded = actor.grounded;
  const coyoteActive = !grounded && !actor.coyoteUsed && actor.lastGroundedAtMs !== null
    && now - actor.lastGroundedAtMs <= runtime.definition.physics.coyoteTimeMs + EPS;
  if (!grounded && !coyoteActive) return reject('coyote time expired');

  const normalized = { x: direction.x / length, y: direction.y / length };
  const requestedEnd = {
    x: actor.pos.x + normalized.x * runtime.definition.physics.dodgeDistance,
    y: actor.pos.y + normalized.y * runtime.definition.physics.dodgeDistance,
  };
  const end = clampPoint(runtime, requestedEnd, actor.radius);
  const actualDistance = Math.hypot(end.x - actor.pos.x, end.y - actor.pos.y);
  if (actualDistance <= EPS) return reject('dodge has no available movement');
  const start = clone(actor.pos);
  actor.dodge = {
    direction: normalized,
    start,
    end,
    startedAtMs: now,
    durationMs: runtime.definition.physics.dodgeDurationMs,
    distance: actualDistance,
    arcHeight: runtime.definition.physics.dodgeArcHeight,
  };
  actor.dodgeCooldownUntilMs = now + runtime.definition.physics.dodgeCooldownMs;
  actor.grounded = false;
  delete actor.groundSegmentId;
  actor.vz = 0;
  actor.coyoteUsed = true;
  actor.knockback = undefined;
  const events: MapEvent[] = [{
    kind: 'dodgeStarted', actorId, direction: { ...normalized }, distance: actualDistance,
  }];
  const pushedActorIds = pushDodgeTargets(runtime, actor, events);
  return { actorId, accepted: true, pushedActorIds, events };
}

/**
 * Advance terrain, debris, dodges, knockback, gravity, landing, and liquid impacts.
 * Use the same fixed-step cadence as the legacy simulation; variable-rate callers
 * should accumulate time before calling this function.
 */
export function tickMap(runtime: MapRuntime, dtMs: number, timeMs = runtime.timeMs + dtMs): MapEvent[] {
  if (!finite(dtMs) || dtMs <= 0) throw new Error(`tickMap: dtMs must be > 0, got ${dtMs}`);
  if (!finite(timeMs) || timeMs < runtime.timeMs - EPS) {
    throw new Error(`tickMap: timeMs must not move backwards, got ${timeMs}`);
  }
  const events: MapEvent[] = [];
  // The explicit map step supplies the already-advanced combat clock. Standalone
  // callers use the default and advance by exactly one fixed step.
  runtime.timeMs = timeMs;
  tickSegments(runtime, events);
  tickDebris(runtime, dtMs, events);
  for (const actor of runtime.actors.values()) tickActor(runtime, actor, dtMs, events);
  runtime.tick += 1;
  return events;
}

export function serializeMap(runtime: MapRuntime): SerializedMap {
  return clone({
    version: 1 as const,
    definition: runtime.definition,
    timeMs: runtime.timeMs,
    tick: runtime.tick,
    nextDebrisIndex: runtime.nextDebrisIndex,
    segments: [...runtime.segments.values()],
    debris: [...runtime.debris.values()],
    actors: [...runtime.actors.values()],
  });
}

/** Terrain/debris snapshot for a session whose canonical actors share Actor records. */
export function serializeMapTerrain(runtime: MapRuntime): SerializedMap {
  return clone({
    version: 1 as const,
    definition: runtime.definition,
    timeMs: runtime.timeMs,
    tick: runtime.tick,
    nextDebrisIndex: runtime.nextDebrisIndex,
    segments: [...runtime.segments.values()],
    debris: [...runtime.debris.values()],
  });
}

export function deserializeMap(snapshot: SerializedMap): MapRuntime {
  if (!snapshot || typeof snapshot !== 'object') throw new Error('deserializeMap: malformed snapshot');
  if (snapshot.version !== 1) throw new Error('deserializeMap: unsupported version');
  if (!finite(snapshot.timeMs) || snapshot.timeMs < 0 || !Number.isInteger(snapshot.tick) || snapshot.tick < 0
    || !Number.isInteger(snapshot.nextDebrisIndex) || snapshot.nextDebrisIndex < 0
    || !Array.isArray(snapshot.segments) || !Array.isArray(snapshot.debris)
    || (snapshot.actors !== undefined && !Array.isArray(snapshot.actors))) {
    throw new Error('deserializeMap: malformed snapshot');
  }
  const runtime = createMap(snapshot.definition);
  runtime.timeMs = snapshot.timeMs;
  runtime.tick = snapshot.tick;
  runtime.nextDebrisIndex = snapshot.nextDebrisIndex;
  runtime.segments = new Map();
  for (const segment of snapshot.segments) {
    const copy = clone(segment);
    if (runtime.segments.has(copy.id)) throw new Error(`deserializeMap: duplicate segment '${copy.id}'`);
    runtime.segments.set(copy.id, copy);
  }
  runtime.debris = new Map();
  for (const debris of snapshot.debris) {
    const copy = clone(debris);
    if (runtime.debris.has(copy.id)) throw new Error(`deserializeMap: duplicate debris '${copy.id}'`);
    runtime.debris.set(copy.id, copy);
  }
  runtime.actors = new Map();
  for (const actor of snapshot.actors ?? []) {
    const copy = clone(actor);
    if (runtime.actors.has(copy.id)) throw new Error(`deserializeMap: duplicate actor '${copy.id}'`);
    runtime.actors.set(copy.id, copy);
  }
  rebuildSegmentIndex(runtime);
  return runtime;
}
