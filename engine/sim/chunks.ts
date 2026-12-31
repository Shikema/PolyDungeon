// engine/sim/chunks.ts
// Pure spatial chunk geometry and loaded-state bookkeeping. This module deliberately
// does not own actors or worlds: the game session snapshots those when a chunk is
// unloaded, then restores them when the chunk becomes visible again.

import type { Bounds } from './world.js';
import type { Vec2 } from '../core/math.js';
import {
  collapseMapSegment,
  getMapSegmentAt,
  restoreMapSegment,
  setMapSegmentElevation,
  setMapSegmentLiquid,
  type MapRuntime,
} from './map.js';
import {
  mapRectCenter,
  type MapEvent,
  type MapLiquidDef,
  type MapRect,
} from '../core/map.js';

export interface ChunkState {
  /** Stable id, also used as the snapshot key. */
  id: string;
  cx: number;
  cy: number;
  loaded: boolean;
}

export interface ChunkManager {
  bounds: Bounds;
  /** Chunk edge length in world units. */
  size: number;
  cols: number;
  rows: number;
  chunks: Map<string, ChunkState>;
}

export interface ChunkLoadChange {
  loaded: string[];
  unloaded: string[];
}

export function chunkId(cx: number, cy: number): string {
  return `${cx}:${cy}`;
}

export function createChunkManager(bounds: Bounds, size = 16): ChunkManager {
  if (!(Number.isFinite(size) && size > 0)) throw new Error(`createChunkManager: size must be > 0, got ${size}`);
  if (![bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].every(Number.isFinite)
    || !(bounds.minX < bounds.maxX && bounds.minY < bounds.maxY)) {
    throw new Error('createChunkManager: bounds must be finite with min < max');
  }
  const cols = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / size));
  const rows = Math.max(1, Math.ceil((bounds.maxY - bounds.minY) / size));
  const chunks = new Map<string, ChunkState>();
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const id = chunkId(cx, cy);
      chunks.set(id, { id, cx, cy, loaded: true });
    }
  }
  return { bounds: { ...bounds }, size, cols, rows, chunks };
}

export function chunkCoordinates(manager: ChunkManager, pos: Vec2): { cx: number; cy: number } {
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) throw new Error('chunkCoordinates: position must be finite');
  const cx = Math.min(manager.cols - 1, Math.max(0, Math.floor((pos.x - manager.bounds.minX) / manager.size)));
  const cy = Math.min(manager.rows - 1, Math.max(0, Math.floor((pos.y - manager.bounds.minY) / manager.size)));
  return { cx, cy };
}

export function chunkAt(manager: ChunkManager, pos: Vec2): ChunkState {
  const { cx, cy } = chunkCoordinates(manager, pos);
  const state = manager.chunks.get(chunkId(cx, cy));
  if (!state) throw new Error(`chunkAt: missing chunk '${chunkId(cx, cy)}'`);
  return state;
}

export function chunkBounds(manager: ChunkManager, id: string): Bounds {
  const state = manager.chunks.get(id);
  if (!state) throw new Error(`chunkBounds: missing chunk '${id}'`);
  return {
    minX: manager.bounds.minX + state.cx * manager.size,
    minY: manager.bounds.minY + state.cy * manager.size,
    maxX: Math.min(manager.bounds.maxX, manager.bounds.minX + (state.cx + 1) * manager.size),
    maxY: Math.min(manager.bounds.maxY, manager.bounds.minY + (state.cy + 1) * manager.size),
  };
}

/** Return the square neighbourhood around a position, clamped to the grid. */
export function chunksAround(manager: ChunkManager, pos: Vec2, radius = 1): ChunkState[] {
  if (!Number.isInteger(radius) || radius < 0) throw new Error(`chunksAround: radius must be a non-negative integer`);
  const { cx, cy } = chunkCoordinates(manager, pos);
  const result: ChunkState[] = [];
  for (let y = Math.max(0, cy - radius); y <= Math.min(manager.rows - 1, cy + radius); y++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(manager.cols - 1, cx + radius); x++) {
      const state = manager.chunks.get(chunkId(x, y));
      if (state) result.push(state);
    }
  }
  return result;
}

export function setChunkLoaded(manager: ChunkManager, id: string, loaded: boolean): void {
  const state = manager.chunks.get(id);
  if (!state) throw new Error(`setChunkLoaded: missing chunk '${id}'`);
  state.loaded = loaded;
}

/** Compute the desired loaded set without mutating actor state. */
export function desiredChunks(manager: ChunkManager, pos: Vec2, radius = 1): Set<string> {
  return new Set(chunksAround(manager, pos, radius).map((chunk) => chunk.id));
}

/** Mark desired chunks loaded and all others unloaded; actor snapshots are caller-owned. */
export function updateChunkLoading(manager: ChunkManager, pos: Vec2, radius = 1): ChunkLoadChange {
  const desired = desiredChunks(manager, pos, radius);
  const change: ChunkLoadChange = { loaded: [], unloaded: [] };
  for (const chunk of manager.chunks.values()) {
    const shouldLoad = desired.has(chunk.id);
    if (chunk.loaded === shouldLoad) continue;
    chunk.loaded = shouldLoad;
    (shouldLoad ? change.loaded : change.unloaded).push(chunk.id);
  }
  return change;
}

export interface SerializedChunkManager {
  bounds: Bounds;
  size: number;
  chunks: Array<{ id: string; cx: number; cy: number; loaded: boolean }>;
}

export function serializeChunkManager(manager: ChunkManager): SerializedChunkManager {
  return {
    bounds: { ...manager.bounds },
    size: manager.size,
    chunks: [...manager.chunks.values()].map((chunk) => ({
      id: chunk.id,
      cx: chunk.cx,
      cy: chunk.cy,
      loaded: chunk.loaded,
    })),
  };
}

export function deserializeChunkManager(snapshot: SerializedChunkManager): ChunkManager {
  const manager = createChunkManager(snapshot.bounds, snapshot.size);
  if (snapshot.chunks.length !== manager.chunks.size) {
    throw new Error('deserializeChunkManager: snapshot does not contain the complete grid');
  }
  const byId = new Map(manager.chunks);
  const seen = new Set<string>();
  for (const saved of snapshot.chunks) {
    if (seen.has(saved.id)) throw new Error(`deserializeChunkManager: duplicate chunk '${saved.id}'`);
    seen.add(saved.id);
    const chunk = byId.get(saved.id);
    if (!chunk || chunk.cx !== saved.cx || chunk.cy !== saved.cy) {
      throw new Error(`deserializeChunkManager: invalid chunk '${saved.id}'`);
    }
    chunk.loaded = saved.loaded === true;
  }
  return manager;
}

// ---------------------------------------------------------------------------
// Chunk/cell ownership and real MapRuntime deformation commands.
//
// MapSegmentState remains the single source of truth for elevation, pit kind and
// liquid. ChunkTerrain only owns the spatial relationship between those segments;
// it never keeps a second height value that could drift from physics or rendering.
// ---------------------------------------------------------------------------

export interface ChunkCellState {
  /** Map segment id; stable across save/load. */
  id: string;
  chunkId: string;
  rect: MapRect;
}

export interface ChunkTerrain {
  manager: ChunkManager;
  cellsPerChunk: number;
  cells: Map<string, ChunkCellState>;
  byChunk: Map<string, ChunkCellState[]>;
}

export interface SerializedChunkTerrain {
  manager: SerializedChunkManager;
  cellsPerChunk: number;
}

export function createChunkTerrain(
  runtime: MapRuntime,
  chunkSize = runtime.definition.chunkSize,
  cellsPerChunk = runtime.definition.cellsPerChunk,
): ChunkTerrain {
  if (typeof chunkSize !== 'number' || !Number.isFinite(chunkSize) || chunkSize <= 0) {
    throw new Error('createChunkTerrain: chunkSize must be > 0');
  }
  if (typeof cellsPerChunk !== 'number' || !Number.isInteger(cellsPerChunk) || cellsPerChunk <= 0) {
    throw new Error('createChunkTerrain: cellsPerChunk must be a positive integer');
  }
  const manager = createChunkManager(runtime.definition.bounds, chunkSize);
  const terrain: ChunkTerrain = {
    manager,
    cellsPerChunk,
    cells: new Map(),
    byChunk: new Map([...manager.chunks.keys()].map((id) => [id, []])),
  };
  for (const segment of runtime.segments.values()) {
    const center = mapRectCenter(segment.rect);
    const chunk = chunkAt(manager, center);
    const bounds = chunkBounds(manager, chunk.id);
    const eps = 1e-7;
    if (segment.rect.minX < bounds.minX - eps || segment.rect.minY < bounds.minY - eps
      || segment.rect.maxX > bounds.maxX + eps || segment.rect.maxY > bounds.maxY + eps) {
      throw new Error(`createChunkTerrain: segment '${segment.id}' crosses a chunk boundary`);
    }
    const cell: ChunkCellState = { id: segment.id, chunkId: chunk.id, rect: { ...segment.rect } };
    if (terrain.cells.has(cell.id)) throw new Error(`createChunkTerrain: duplicate cell '${cell.id}'`);
    terrain.cells.set(cell.id, cell);
    terrain.byChunk.get(chunk.id)!.push(cell);
  }
  return terrain;
}

export function requireChunkCells(terrain: ChunkTerrain, id: string): ChunkCellState[] {
  const cells = terrain.byChunk.get(id);
  if (!cells) throw new Error(`chunk '${id}' is missing`);
  return cells;
}

export function chunkCellAt(terrain: ChunkTerrain, runtime: MapRuntime, pos: Vec2): ChunkCellState | undefined {
  const segment = getMapSegmentAt(runtime, pos);
  return segment ? terrain.cells.get(segment.id) : undefined;
}

export function loadedChunkCells(terrain: ChunkTerrain): ChunkCellState[] {
  const result: ChunkCellState[] = [];
  for (const chunk of terrain.manager.chunks.values()) {
    if (!chunk.loaded) continue;
    result.push(...(terrain.byChunk.get(chunk.id) ?? []));
  }
  return result;
}

function validateElevationCommand(targetElevation: number, durationMs: number): void {
  if (!Number.isFinite(targetElevation)) throw new Error('chunk elevation: target must be finite');
  if (!Number.isFinite(durationMs) || durationMs < 0) throw new Error('chunk elevation: duration must be >= 0');
}

export function setCellElevation(
  terrain: ChunkTerrain,
  runtime: MapRuntime,
  cellId: string,
  targetElevation: number,
  durationMs = 0,
): MapEvent[] {
  if (!terrain.cells.has(cellId)) throw new Error(`chunk cell '${cellId}' is missing`);
  validateElevationCommand(targetElevation, durationMs);
  return setMapSegmentElevation(runtime, cellId, targetElevation, durationMs);
}

export function adjustCellElevation(
  terrain: ChunkTerrain,
  runtime: MapRuntime,
  cellId: string,
  delta: number,
  durationMs = 0,
): MapEvent[] {
  const cell = terrain.cells.get(cellId);
  if (!cell) throw new Error(`chunk cell '${cellId}' is missing`);
  const segment = runtime.segments.get(cellId);
  if (!segment) throw new Error(`map segment '${cellId}' is missing`);
  return setCellElevation(terrain, runtime, cellId, segment.elevation + delta, durationMs);
}

export function setChunkElevation(
  terrain: ChunkTerrain,
  runtime: MapRuntime,
  chunkId: string,
  targetElevation: number,
  durationMs = 0,
): MapEvent[] {
  const cells = requireChunkCells(terrain, chunkId);
  validateElevationCommand(targetElevation, durationMs);
  const events: MapEvent[] = [];
  for (const cell of cells) events.push(...setMapSegmentElevation(runtime, cell.id, targetElevation, durationMs));
  return events;
}

export function adjustChunkElevation(
  terrain: ChunkTerrain,
  runtime: MapRuntime,
  chunkId: string,
  delta: number,
  durationMs = 0,
): MapEvent[] {
  if (!Number.isFinite(delta)) throw new Error('adjustChunkElevation: delta must be finite');
  const cells = requireChunkCells(terrain, chunkId);
  validateElevationCommand(0, durationMs);
  const events: MapEvent[] = [];
  for (const cell of cells) {
    const segment = runtime.segments.get(cell.id);
    if (!segment) throw new Error(`map segment '${cell.id}' is missing`);
    events.push(...setMapSegmentElevation(runtime, cell.id, segment.elevation + delta, durationMs));
  }
  return events;
}

export interface ChunkPitOptions {
  pitDepth?: number;
  /** Omit to leave an existing liquid unchanged; null explicitly makes a dry pit. */
  liquid?: MapLiquidDef | null;
}

function applyCellPit(
  runtime: MapRuntime,
  cellId: string,
  pit: boolean,
  options: ChunkPitOptions,
): MapEvent[] {
  const segment = runtime.segments.get(cellId);
  if (!segment) throw new Error(`map segment '${cellId}' is missing`);
  if (!pit) return restoreMapSegment(runtime, cellId);
  const pitDepth = options.pitDepth ?? 2;
  if (segment.kind === 'pit') {
    if (options.liquid === undefined) return [];
    return setMapSegmentLiquid(runtime, cellId, options.liquid);
  }
  return collapseMapSegment(runtime, cellId, {
    pitDepth,
    ...(options.liquid ? { liquid: options.liquid } : {}),
  });
}

export function setCellPit(
  terrain: ChunkTerrain,
  runtime: MapRuntime,
  cellId: string,
  pit: boolean,
  options: ChunkPitOptions = {},
): MapEvent[] {
  if (!terrain.cells.has(cellId)) throw new Error(`chunk cell '${cellId}' is missing`);
  return applyCellPit(runtime, cellId, pit, options);
}

export function setChunkPit(
  terrain: ChunkTerrain,
  runtime: MapRuntime,
  chunkId: string,
  pit: boolean,
  options: ChunkPitOptions = {},
): MapEvent[] {
  const cells = requireChunkCells(terrain, chunkId);
  const events: MapEvent[] = [];
  for (const cell of cells) events.push(...applyCellPit(runtime, cell.id, pit, options));
  return events;
}

export function serializeChunkTerrain(terrain: ChunkTerrain): SerializedChunkTerrain {
  return { manager: serializeChunkManager(terrain.manager), cellsPerChunk: terrain.cellsPerChunk };
}

export function deserializeChunkTerrain(snapshot: SerializedChunkTerrain, runtime: MapRuntime): ChunkTerrain {
  if (!snapshot || !snapshot.manager || !Number.isInteger(snapshot.cellsPerChunk) || snapshot.cellsPerChunk <= 0) {
    throw new Error('deserializeChunkTerrain: malformed snapshot');
  }
  if (snapshot.manager.size !== runtime.definition.chunkSize
    || snapshot.cellsPerChunk !== runtime.definition.cellsPerChunk) {
    throw new Error('deserializeChunkTerrain: chunk grid does not match map definition');
  }
  const terrain = createChunkTerrain(runtime, snapshot.manager.size, snapshot.cellsPerChunk);
  const manager = deserializeChunkManager(snapshot.manager);
  if (manager.bounds.minX !== runtime.definition.bounds.minX || manager.bounds.minY !== runtime.definition.bounds.minY
    || manager.bounds.maxX !== runtime.definition.bounds.maxX || manager.bounds.maxY !== runtime.definition.bounds.maxY) {
    throw new Error('deserializeChunkTerrain: bounds do not match map definition');
  }
  terrain.manager = manager;
  return terrain;
}
