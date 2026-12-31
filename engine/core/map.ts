// engine/core/map.ts
// Data-only contracts and pure helpers for the independent 2.5D map core.
//
// X/Y are the ground plane and Z is height (the feet position of an actor). A
// segment's `elevation` is its current rim/top height; a pit's bottom is
// elevation - pitDepth. This module imports no Actor, World, Scene, DOM, or renderer.

import type { Vec2 } from './math.js';
import { isDamageType } from './types.js';
import type { ActorKind, DamageType, Team } from './types.js';

export interface MapVec3 {
  x: number;
  y: number;
  z: number;
}

/** Rectangles use min/max world coordinates, like engine/sim/world.ts obstacles. */
export interface MapRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Liquid ids are extensible; water is the special damage/respawn case. */
export interface MapLiquidDef {
  kind: string;
  /** Liquid depth measured upward from the pit bottom. */
  depth: number;
  /** Required for water. */
  damage?: number;
  /** Required for water. */
  damageType?: DamageType;
}

export type MapSegmentKind = 'floor' | 'pit';

export interface MapSegmentDef {
  id: string;
  rect: MapRect;
  /** Initial rim/top Z. For a pit, the bottom is elevation - pitDepth. */
  elevation: number;
  kind?: MapSegmentKind;
  /** Required for an authored pit; collapse depth is supplied by the collapse command. */
  pitDepth?: number;
  /** Liquid is valid only on pit segments. */
  liquid?: MapLiquidDef;
}

export interface MapPhysicsDef {
  /** Downward acceleration, in Z units per second squared. */
  gravity: number;
  /** Must be strictly greater than MapDefinition.cellSize for the one-cell dodge slice. */
  dodgeDistance: number;
  dodgeDurationMs: number;
  /** Height of the dodge's vertical arc; zero keeps a flat dodge. */
  dodgeArcHeight: number;
  /** Grace period after leaving a floor edge for a dodge request. */
  coyoteTimeMs: number;
  /** Anti-abuse cooldown for map dodges. */
  dodgeCooldownMs: number;
}

export interface MapDefinition {
  id: string;
  bounds: MapRect;
  /** Nominal width of one traversable cell, in world units. */
  cellSize: number;
  /** Optional chunk grid metadata. When present, each segment belongs to one chunk/cell. */
  chunkSize?: number;
  /** Number of cells along each chunk edge (cellsPerChunk² cells per chunk). */
  cellsPerChunk?: number;
  physics: MapPhysicsDef;
  segments: MapSegmentDef[];
}

export interface MapSegmentMotion {
  fromElevation: number;
  toElevation: number;
  startedAtMs: number;
  durationMs: number;
}

/** Live, JSON-serializable segment state. */
export interface MapSegmentState extends MapSegmentDef {
  kind: MapSegmentKind;
  elevation: number;
  baseElevation: number;
  pitDepth: number;
  collapsed: boolean;
  motion?: MapSegmentMotion;
}

export type MapDebrisStatePhase = 'falling' | 'blocking' | 'destroyed';

/** Ceiling debris. `z` is the bottom of the debris body. */
export interface MapDebrisState {
  id: string;
  segmentId: string;
  /** Horizontal center of the debris body. */
  pos: Vec2;
  phase: MapDebrisStatePhase;
  z: number;
  vz: number;
  hp: number;
  maxHp: number;
  radius: number;
  height: number;
  spawnedAtMs: number;
  landedAtMs?: number;
  destroyedAtMs?: number;
}

export interface MapDodgeState {
  direction: Vec2;
  start: MapVec3;
  end: Vec2;
  startedAtMs: number;
  durationMs: number;
  distance: number;
  arcHeight: number;
}

export interface MapKnockbackState {
  direction: Vec2;
  speed: number;
  distanceRemaining: number;
  sourceId: string;
}

export interface MapLiquidContact {
  segmentId: string;
  liquidKind: string;
}

/**
 * Standalone canonical actor body used by the map runtime. Combat actors may share
 * this structural state directly; the core never requires an Actor or a component.
 */
export interface MapActorState {
  id: string;
  kind: ActorKind;
  team?: Team;
  pos: MapVec3;
  vel: Vec2;
  vz: number;
  radius: number;
  height: number;
  alive: boolean;
  buffed: boolean;
  grounded: boolean;
  groundSegmentId?: string;
  lastGroundedAtMs: number | null;
  /** Last safe floor position used by the water respawn rule. */
  lastSafe: MapVec3 | null;
  coyoteUsed: boolean;
  dodgeCooldownUntilMs: number;
  dodge?: MapDodgeState;
  knockback?: MapKnockbackState;
  liquidContact?: MapLiquidContact;
}

export type MapLiquidEffect = 'damage_respawn' | 'death';

export type MapEvent =
  | { kind: 'segmentMoveStarted'; segmentId: string; fromElevation: number; toElevation: number; durationMs: number }
  | { kind: 'segmentMoved'; segmentId: string; elevation: number }
  | { kind: 'segmentCollapsed'; segmentId: string; pitDepth: number }
  | { kind: 'segmentRestored'; segmentId: string }
  | { kind: 'liquidChanged'; segmentId: string; liquidKind: string | null }
  | { kind: 'debrisSpawned'; debrisId: string; segmentId: string }
  | { kind: 'debrisLanded'; debrisId: string; segmentId: string; z: number }
  | { kind: 'debrisDamaged'; debrisId: string; hp: number }
  | { kind: 'debrisDestroyed'; debrisId: string; segmentId: string }
  | { kind: 'dodgeStarted'; actorId: string; direction: Vec2; distance: number }
  | { kind: 'dodgeEnded'; actorId: string }
  | { kind: 'dodgePush'; sourceId: string; targetId: string; direction: Vec2; distance: number }
  | {
      kind: 'actorLiquid';
      actorId: string;
      segmentId: string;
      liquidKind: string;
      effect: MapLiquidEffect;
      damage?: { amount: number; damageType: DamageType };
      respawn?: MapVec3;
    }
  | { kind: 'actorRespawned'; actorId: string; from: MapVec3; to: MapVec3 }
  | { kind: 'actorLanded'; actorId: string; segmentId: string; z: number }
  | { kind: 'actorDied'; actorId: string; cause: 'liquid' | 'fall'; liquidKind?: string };

/** JSON snapshot of the complete isolated map runtime, including actor bodies. */
export interface SerializedMap {
  version: 1;
  definition: MapDefinition;
  timeMs: number;
  tick: number;
  nextDebrisIndex: number;
  segments: MapSegmentState[];
  debris: MapDebrisState[];
  /** Optional for standalone map snapshots; session snapshots may share Actor records. */
  actors?: MapActorState[];
}

export interface MapEnemyLike {
  kind: ActorKind;
  alive: boolean;
  buffed?: boolean;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validRect(value: unknown): value is MapRect {
  const r = record(value);
  return !!r && finite(r.minX) && finite(r.minY) && finite(r.maxX) && finite(r.maxY)
    && r.minX < r.maxX && r.minY < r.maxY;
}

function validateLiquid(
  value: unknown,
  path: string,
  pitDepth: number | undefined,
  errs: string[],
): void {
  const liquid = record(value);
  if (!liquid) {
    errs.push(`${path} must be an object`);
    return;
  }
  if (typeof liquid.kind !== 'string' || liquid.kind.length === 0) {
    errs.push(`${path}.kind must be a non-empty string`);
  }
  if (!finite(liquid.depth) || liquid.depth <= 0) errs.push(`${path}.depth must be > 0`);
  if (finite(pitDepth) && finite(liquid.depth) && liquid.depth > pitDepth) {
    errs.push(`${path}.depth cannot exceed the pit depth`);
  }
  if (liquid.kind === 'water') {
    if (!finite(liquid.damage) || liquid.damage < 0) {
      errs.push(`${path}.damage must be a finite number >= 0 for water`);
    }
    if (typeof liquid.damageType !== 'string' || !isDamageType(liquid.damageType)) {
      errs.push(`${path}.damageType must be a DamageType for water`);
    }
  } else if (liquid.damage !== undefined || liquid.damageType !== undefined) {
    errs.push(`${path}: non-water liquids are lethal and cannot declare damage metadata`);
  }
}

/** Validate one liquid against a pit's depth without constructing a whole map. */
export function validateMapLiquid(value: unknown, pitDepth?: number): string[] {
  const errs: string[] = [];
  validateLiquid(value, 'liquid', pitDepth, errs);
  return errs;
}

/** Validate content without throwing; creation reports useful content errors. */
export function validateMapDefinition(def: unknown): string[] {
  const errs: string[] = [];
  const d = record(def);
  if (!d) return ['map definition must be an object'];
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  if (!validRect(d.bounds)) errs.push('bounds must be a finite min<max rectangle');
  if (!finite(d.cellSize) || d.cellSize <= 0) errs.push('cellSize must be > 0');
  if (d.chunkSize !== undefined && (!finite(d.chunkSize) || d.chunkSize <= 0)) {
    errs.push('chunkSize must be > 0 when present');
  }
  if (d.cellsPerChunk !== undefined && (!finite(d.cellsPerChunk) || !Number.isInteger(d.cellsPerChunk) || d.cellsPerChunk <= 0)) {
    errs.push('cellsPerChunk must be a positive integer when present');
  }
  if ((d.chunkSize === undefined) !== (d.cellsPerChunk === undefined)) {
    errs.push('chunkSize and cellsPerChunk must be supplied together');
  }

  const physics = record(d.physics);
  if (!physics) {
    errs.push('physics must be an object');
  } else {
    if (!finite(physics.gravity) || physics.gravity <= 0) errs.push('physics.gravity must be > 0');
    if (!finite(physics.dodgeDistance) || physics.dodgeDistance <= 0) {
      errs.push('physics.dodgeDistance must be > 0');
    } else if (finite(d.cellSize) && physics.dodgeDistance <= d.cellSize) {
      errs.push('physics.dodgeDistance must be greater than cellSize');
    }
    if (!finite(physics.dodgeDurationMs) || physics.dodgeDurationMs <= 0) {
      errs.push('physics.dodgeDurationMs must be > 0');
    }
    if (!finite(physics.dodgeArcHeight) || physics.dodgeArcHeight < 0) {
      errs.push('physics.dodgeArcHeight must be a finite number >= 0');
    }
    if (!finite(physics.coyoteTimeMs) || physics.coyoteTimeMs < 0) {
      errs.push('physics.coyoteTimeMs must be a finite number >= 0');
    }
    if (!finite(physics.dodgeCooldownMs) || physics.dodgeCooldownMs < 0) {
      errs.push('physics.dodgeCooldownMs must be a finite number >= 0');
    }
  }

  if (!Array.isArray(d.segments)) {
    errs.push('segments must be an array');
    return errs;
  }
  const ids = new Set<string>();
  const rects: Array<{ id: string; rect: MapRect }> = [];
  d.segments.forEach((raw, index) => {
    const path = `segments[${index}]`;
    const segment = record(raw);
    if (!segment) {
      errs.push(`${path} must be an object`);
      return;
    }
    if (typeof segment.id !== 'string' || segment.id.length === 0) errs.push(`${path}.id must be a non-empty string`);
    else if (ids.has(segment.id)) errs.push(`${path}.id duplicates '${segment.id}'`);
    else ids.add(segment.id);
    if (!finite(segment.elevation)) errs.push(`${path}.elevation must be finite`);
    const kind = segment.kind ?? 'floor';
    if (kind !== 'floor' && kind !== 'pit') errs.push(`${path}.kind must be 'floor' or 'pit'`);
    if (kind === 'pit' && (!finite(segment.pitDepth) || segment.pitDepth <= 0)) {
      errs.push(`${path}.pitDepth must be > 0 for a pit`);
    }
    if (kind === 'floor' && segment.pitDepth !== undefined && (!finite(segment.pitDepth) || segment.pitDepth < 0)) {
      errs.push(`${path}.pitDepth must be >= 0 when present`);
    }
    if (!validRect(segment.rect)) {
      errs.push(`${path}.rect must be a finite min<max rectangle`);
    } else {
      if (validRect(d.bounds)) {
        const r = segment.rect;
        const b = d.bounds;
        if (r.minX < b.minX || r.minY < b.minY || r.maxX > b.maxX || r.maxY > b.maxY) {
          errs.push(`${path}.rect must be inside bounds`);
        }
      }
      if (typeof segment.id === 'string') rects.push({ id: segment.id, rect: segment.rect });
    }
    if (segment.liquid !== undefined) {
      if (kind !== 'pit') errs.push(`${path}.liquid requires kind 'pit'`);
      else validateLiquid(
        segment.liquid,
        `${path}.liquid`,
        typeof segment.pitDepth === 'number' && Number.isFinite(segment.pitDepth) ? segment.pitDepth : undefined,
        errs,
      );
    }
  });

  // Overlapping segments make floor/liquid queries ambiguous. Touching edges are OK.
  // Sweep by minX instead of comparing every pair: chunk maps can contain thousands
  // of cells, while a normal authored range still gets exactly the same diagnostics.
  const ordered = [...rects].sort((a, b) => a.rect.minX - b.rect.minX || a.rect.minY - b.rect.minY);
  const active: Array<{ id: string; rect: MapRect }> = [];
  for (const current of ordered) {
    for (let i = active.length - 1; i >= 0; i -= 1) {
      if (active[i].rect.maxX <= current.rect.minX + 1e-9) active.splice(i, 1);
    }
    for (const previous of active) {
      const overlapX = Math.min(current.rect.maxX, previous.rect.maxX) - Math.max(current.rect.minX, previous.rect.minX);
      const overlapY = Math.min(current.rect.maxY, previous.rect.maxY) - Math.max(current.rect.minY, previous.rect.minY);
      if (overlapX > 1e-9 && overlapY > 1e-9) errs.push(`segments '${previous.id}' and '${current.id}' overlap`);
    }
    active.push(current);
  }
  return errs;
}

export function mapRectContains(rect: MapRect, pos: Vec2): boolean {
  return pos.x >= rect.minX && pos.x <= rect.maxX && pos.y >= rect.minY && pos.y <= rect.maxY;
}

export function mapRectCenter(rect: MapRect): Vec2 {
  return { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 };
}

/** Bottom Z of a segment; floor segments have zero pit depth. */
export function mapSegmentBottom(segment: Pick<MapSegmentState, 'elevation' | 'pitDepth'>): number {
  return segment.elevation - segment.pitDepth;
}

/** Walkable floor Z, or null when the segment is a hole. */
export function mapSegmentFloorElevation(
  segment: Pick<MapSegmentState, 'elevation' | 'kind'>,
): number | null {
  return segment.kind === 'floor' ? segment.elevation : null;
}

/** Absolute Z of the liquid surface, or null for a dry pit/floor. */
export function mapLiquidSurface(
  segment: Pick<MapSegmentState, 'kind' | 'elevation' | 'pitDepth' | 'liquid'>,
): number | null {
  if (segment.kind !== 'pit' || !segment.liquid) return null;
  return mapSegmentBottom(segment) + segment.liquid.depth;
}

/** The selected liquid rule: water damages and respawns; every other id is lethal. */
export function mapLiquidEffect(liquid: Pick<MapLiquidDef, 'kind'>): MapLiquidEffect {
  return liquid.kind === 'water' ? 'damage_respawn' : 'death';
}

/**
 * Initial push policy: only an ordinary, unbuffed `enemy`. Boss/elite separation is
 * preserved, and minion/hazard/deployable kinds are not implicitly promoted.
 */
export function isOrdinaryMapEnemy(actor: MapEnemyLike): boolean {
  return actor.alive && actor.kind === 'enemy' && actor.buffed !== true;
}
