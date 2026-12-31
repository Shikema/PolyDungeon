// tests/unit/chunk-terrain.test.ts
// Real chunk/cell ownership, deformation, physics and v2 persistence regressions.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  adjustChunkElevation,
  adjustCellElevation,
  chunkCellAt,
  createChunkTerrain,
  loadedChunkCells,
  setCellPit,
} from '../../engine/sim/chunks.js';
import { createMap, getMapSegmentAt, tickMap } from '../../engine/sim/map.js';
import { MAP_CONTENT, MAP_DEFINITION } from '../../game/content/map.js';
import { createMapSession, MAP_LOAD_RADIUS, setMapSessionChunkLoadRadius } from '../../game/map-session.js';
import { mapLoadRadiusForCamera } from '../../game/chunk-loading.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { mapSessionView } from '../../game/map-view.js';

const water = { kind: 'water', depth: 1, damage: 7, damageType: 'magical' as const };

test('chunk terrain: 400 chunks own 6,400 independent cells', () => {
  const session = createMapSession();
  const terrain = session.chunkTerrain!;
  assert.equal(session.map.segments.size, 6400);
  assert.equal(terrain.manager.chunks.size, 400);
  assert.equal(terrain.cells.size, 6400);
  assert.ok([...terrain.byChunk.values()].every((cells) => cells.length === 16));
  const cell = chunkCellAt(terrain, session.map, session.player.pos)!;
  const sibling = terrain.byChunk.get(cell.chunkId)!.find((candidate) => candidate.id !== cell.id)!;
  const before = session.map.segments.get(sibling.id)!.elevation;
  adjustCellElevation(terrain, session.map, cell.id, 1.25);
  assert.equal(session.map.segments.get(cell.id)!.elevation, 1.25);
  assert.equal(session.map.segments.get(sibling.id)!.elevation, before);
});

test('chunk terrain: timed chunk motion changes real segment state and carries a grounded actor', () => {
  const map = createMap(MAP_DEFINITION);
  const terrain = createChunkTerrain(map, MAP_DEFINITION.chunkSize, MAP_DEFINITION.cellsPerChunk);
  const session = createMapSession();
  const cell = chunkCellAt(terrain, map, MAP_CONTENT.spawn)!;
  const before = [...terrain.byChunk.get(cell.chunkId)!.values()].map((entry) => map.segments.get(entry.id)!.elevation);
  adjustChunkElevation(terrain, map, cell.chunkId, 1, 100);
  assert.ok(terrain.byChunk.get(cell.chunkId)!.every((entry) => map.segments.get(entry.id)!.motion));
  tickMap(map, 50);
  for (const entry of terrain.byChunk.get(cell.chunkId)!) {
    assert.ok(Math.abs(map.segments.get(entry.id)!.elevation - 0.5) < 1e-6);
  }
  tickMap(map, 50);
  for (const [index, entry] of terrain.byChunk.get(cell.chunkId)!.entries()) {
    assert.ok(Math.abs(map.segments.get(entry.id)!.elevation - (before[index] + 1)) < 1e-6);
  }
  // The session actor is carried by the same MapRuntime command path, not a visual offset.
  const liveCell = chunkCellAt(session.chunkTerrain!, session.map, session.player.pos)!;
  adjustCellElevation(session.chunkTerrain!, session.map, liveCell.id, 2);
  assert.equal((session.player.pos as { z?: number }).z, 2);
  const view = mapSessionView(session);
  assert.equal(view.actors.find((actor) => actor.id === 'player')?.z, 2);
  assert.equal(view.zones.some((zone) => zone.label === 'MOVING FLOOR'), false);
});

test('chunk terrain: cell pit and restore use canonical liquid/floor state', () => {
  const map = createMap(MAP_DEFINITION);
  const terrain = createChunkTerrain(map, MAP_DEFINITION.chunkSize, MAP_DEFINITION.cellsPerChunk);
  const cell = chunkCellAt(terrain, map, MAP_CONTENT.spawn)!;
  setCellPit(terrain, map, cell.id, true, { pitDepth: 2, liquid: water });
  assert.equal(map.segments.get(cell.id)?.kind, 'pit');
  assert.deepEqual(map.segments.get(cell.id)?.liquid, water);
  setCellPit(terrain, map, cell.id, false);
  assert.equal(map.segments.get(cell.id)?.kind, 'floor');
  assert.equal(map.segments.get(cell.id)?.liquid, undefined);
});

test('chunk loading: camera coverage grows without exposing unloaded terrain cells', () => {
  const session = createMapSession();
  setMapSessionChunkLoadRadius(session, 0);
  assert.equal([...session.chunkTerrain!.manager.chunks.values()].filter((chunk) => chunk.loaded).length, 1);
  const isolatedView = mapSessionView(session);
  assert.equal(isolatedView.terrain?.length, loadedChunkCells(session.chunkTerrain!).length);
  assert.equal(isolatedView.zones.some((zone) => zone.color === 'pit'), false,
    'an unloaded authored pit cannot leave stale view metadata');

  const mobileRadius = mapLoadRadiusForCamera(0.9, 420 / 860, 8);
  assert.ok(mobileRadius >= 5);
  setMapSessionChunkLoadRadius(session, mobileRadius);
  const mobileLoaded = [...session.chunkTerrain!.manager.chunks.values()].filter((chunk) => chunk.loaded).length;
  assert.ok(mobileLoaded > 1);
  const mobileView = mapSessionView(session);
  assert.equal(mobileView.terrain?.length, loadedChunkCells(session.chunkTerrain!).length);
  const loadedCells = new Set(loadedChunkCells(session.chunkTerrain!).map((cell) => cell.id));
  for (const zone of mobileView.zones.filter((candidate) => candidate.color === 'pit')) {
    const segment = getMapSegmentAt(session.map, { x: zone.offset?.x ?? 0, y: zone.offset?.y ?? 0 });
    assert.ok(segment && loadedCells.has(segment.id), 'pit view metadata stays inside loaded cells');
  }

  const zoomedRadius = mapLoadRadiusForCamera(3, 420 / 860, 8);
  assert.ok(zoomedRadius > mobileRadius);
  setMapSessionChunkLoadRadius(session, zoomedRadius);
  assert.ok([...session.chunkTerrain!.manager.chunks.values()].filter((chunk) => chunk.loaded).length >= mobileLoaded);
});

test('chunk terrain: early v2 snapshots without content keep their saved definition', () => {
  const session = createMapSession();
  const snapshot = JSON.parse(mapSessionToJSON(session));
  delete snapshot.content;
  snapshot.main.map.definition.id = 'saved_without_content';
  const restored = mapSessionFromJSON(JSON.stringify(snapshot));
  assert.equal(restored.main.map.definition.id, 'saved_without_content');
  assert.equal(restored.content.definition.id, 'saved_without_content');
  assert.equal(restored.chunkLoadRadius, MAP_LOAD_RADIUS);
});

test('chunk terrain: v2 restores heights, pit state, loaded chunks and camera radius', () => {
  const session = createMapSession();
  setMapSessionChunkLoadRadius(session, 7);
  const terrain = session.chunkTerrain!;
  const cell = chunkCellAt(terrain, session.map, session.player.pos)!;
  adjustCellElevation(terrain, session.map, cell.id, 0.75);
  setCellPit(terrain, session.map, cell.id, true, { pitDepth: 2, liquid: water });
  terrain.manager.chunks.get(cell.chunkId)!.loaded = false;
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.map.segments.get(cell.id)?.elevation, 0.75);
  assert.equal(restored.map.segments.get(cell.id)?.kind, 'pit');
  assert.equal(restored.chunkTerrain?.manager.chunks.get(cell.chunkId)?.loaded, false);
  assert.equal(restored.chunkTerrain?.cells.get(cell.id)?.chunkId, cell.chunkId);
  assert.equal(restored.chunkLoadRadius, 7);
  assert.equal(mapSessionView(restored).terrain?.length, loadedChunkCells(restored.chunkTerrain!).length);
});
