// engine/sim/chunks.ts
// Pure spatial chunk geometry and loaded-state bookkeeping. This module deliberately
// does not own actors or worlds: the game session snapshots those when a chunk is
// unloaded, then restores them when the chunk becomes visible again.

import type { Bounds } from './world.js';
import type { Vec2 } from '../core/math.js';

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
