// game/terrain-controls.ts
// User-facing commands for the canonical chunk/cell map. This module contains no
// rendering state: every action delegates to engine/sim/chunks.ts and MapRuntime.

import {
  adjustChunkElevation,
  adjustCellElevation,
  chunkCellAt,
  setCellPit,
  type ChunkCellState,
} from '../engine/sim/chunks.js';
import type { MapEvent } from '../engine/core/map.js';
import type { MapSession } from './map-session.js';

export const TERRAIN_ELEVATION_STEP = 0.5;
export const TERRAIN_MOTION_MS = 180;

export type TerrainAction =
  | 'raise-chunk'
  | 'lower-chunk'
  | 'raise-cell'
  | 'lower-cell'
  | 'water-cell'
  | 'dry-cell'
  | 'restore-cell';

export interface TerrainSelection {
  cell: ChunkCellState;
  chunkId: string;
}

export interface TerrainCommandResult {
  ok: boolean;
  reason?: string;
  selection?: TerrainSelection;
  events: MapEvent[];
}

export function terrainSelection(session: MapSession): TerrainSelection | undefined {
  if (session.activeArenaId) return undefined;
  const terrain = session.main.chunkTerrain ?? session.chunkTerrain;
  if (!terrain) return undefined;
  const cell = chunkCellAt(terrain, session.main.map, session.player.pos);
  return cell ? { cell, chunkId: cell.chunkId } : undefined;
}

function result(selection: TerrainSelection | undefined, events: MapEvent[] = []): TerrainCommandResult {
  return selection ? { ok: true, selection, events } : { ok: false, reason: 'Move onto the chunk map first.', events };
}

export function applyTerrainAction(session: MapSession, action: TerrainAction): TerrainCommandResult {
  const terrain = session.main.chunkTerrain ?? session.chunkTerrain;
  const selection = terrainSelection(session);
  if (!terrain || !selection) return result(selection);
  const { cell, chunkId } = selection;
  const map = session.main.map;
  switch (action) {
    case 'raise-chunk':
      return result(selection, adjustChunkElevation(terrain, map, chunkId, TERRAIN_ELEVATION_STEP, TERRAIN_MOTION_MS));
    case 'lower-chunk':
      return result(selection, adjustChunkElevation(terrain, map, chunkId, -TERRAIN_ELEVATION_STEP, TERRAIN_MOTION_MS));
    case 'raise-cell':
      return result(selection, adjustCellElevation(terrain, map, cell.id, TERRAIN_ELEVATION_STEP, TERRAIN_MOTION_MS));
    case 'lower-cell':
      return result(selection, adjustCellElevation(terrain, map, cell.id, -TERRAIN_ELEVATION_STEP, TERRAIN_MOTION_MS));
    case 'water-cell':
      return result(selection, setCellPit(terrain, map, cell.id, true, {
        pitDepth: 2,
        liquid: { kind: 'water', depth: 1, damage: 7, damageType: 'magical' },
      }));
    case 'dry-cell':
      return result(selection, setCellPit(terrain, map, cell.id, true, { pitDepth: 2, liquid: null }));
    case 'restore-cell':
      return result(selection, setCellPit(terrain, map, cell.id, false));
  }
}
