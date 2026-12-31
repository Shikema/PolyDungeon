// game/render/terrain-geometry.ts
// Build a batched heightfield from renderer-facing cells. No simulation state is
// imported: MapRuntime remains authoritative and this module only creates geometry.

import * as THREE from 'three';
import type { ViewTerrainCell } from '../view-state.js';

interface GeometryData {
  positions: number[];
  colors: number[];
}

type Point = readonly [number, number, number];

function makeGeometry(data: GeometryData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(data.colors, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

function pushQuad(data: GeometryData, points: readonly [Point, Point, Point, Point], color: THREE.Color): void {
  for (const index of [0, 1, 2, 0, 2, 3]) {
    const point = points[index];
    data.positions.push(point[0], point[1], point[2]);
    data.colors.push(color.r, color.g, color.b);
  }
}

function cellKey(cell: ViewTerrainCell): string {
  return `${cell.minX.toFixed(4)},${cell.minY.toFixed(4)}`;
}

interface Edge {
  dx: number;
  dy: number;
  a: readonly [number, number];
  b: readonly [number, number];
}

function edges(cell: ViewTerrainCell): Edge[] {
  const { minX, minY, maxX, maxY } = cell;
  const w = maxX - minX;
  const h = maxY - minY;
  return [
    { dx: 0, dy: -h, a: [minX, minY], b: [maxX, minY] },
    { dx: 0, dy: h, a: [maxX, maxY], b: [minX, maxY] },
    { dx: -w, dy: 0, a: [minX, maxY], b: [minX, minY] },
    { dx: w, dy: 0, a: [maxX, minY], b: [maxX, maxY] },
  ];
}

function neighborAt(
  cell: ViewTerrainCell,
  byMin: Map<string, ViewTerrainCell>,
  edge: Edge,
): ViewTerrainCell | undefined {
  const w = cell.maxX - cell.minX;
  const h = cell.maxY - cell.minY;
  const x = (cell.minX + cell.maxX) / 2 + edge.dx - w / 2;
  const y = (cell.minY + cell.maxY) / 2 + edge.dy - h / 2;
  return byMin.get(`${x.toFixed(4)},${y.toFixed(4)}`);
}

function pushSide(
  data: GeometryData,
  edge: Edge,
  top: number,
  bottom: number,
  color: THREE.Color,
): void {
  if (top - bottom <= 1e-7) return;
  pushQuad(data, [
    [edge.a[0], top, edge.a[1]],
    [edge.b[0], top, edge.b[1]],
    [edge.b[0], bottom, edge.b[1]],
    [edge.a[0], bottom, edge.a[1]],
  ], color);
}

function pushHorizontal(
  data: GeometryData,
  cell: ViewTerrainCell,
  height: number,
  inset: number,
  color: THREE.Color,
): void {
  const minX = cell.minX + inset;
  const maxX = cell.maxX - inset;
  const minY = cell.minY + inset;
  const maxY = cell.maxY - inset;
  if (maxX <= minX || maxY <= minY) return;
  pushQuad(data, [
    [minX, height, minY],
    [maxX, height, minY],
    [maxX, height, maxY],
    [minX, height, maxY],
  ], color);
}

/** Build solid and transparent liquid geometries in one batch each. */
export function buildTerrainGeometries(cells: ViewTerrainCell[]): {
  solid: THREE.BufferGeometry;
  liquid: THREE.BufferGeometry;
} {
  const solid: GeometryData = { positions: [], colors: [] };
  const liquid: GeometryData = { positions: [], colors: [] };
  const byMin = new Map(cells.map((cell) => [cellKey(cell), cell]));
  const cellEdges = new Map(cells.map((cell) => [cell.id, edges(cell)]));

  for (const cell of cells) {
    const color = new THREE.Color(cell.kind === 'pit' ? 0x111827 : 0x26334a);
    if (cell.kind === 'floor') {
      const chunkHash = [...cell.chunkId].reduce((sum, char) => sum + char.charCodeAt(0), 0);
      color.offsetHSL(0, 0, Math.max(-0.10, Math.min(0.16, cell.elevation * 0.025))
        + ((chunkHash % 3) - 1) * 0.012);
      pushHorizontal(solid, cell, cell.elevation, 0, color);
      const sideColor = color.clone().multiplyScalar(0.72);
      for (const edge of cellEdges.get(cell.id) ?? []) {
        const neighbor = neighborAt(cell, byMin, edge);
        // Pit walls are emitted by the pit cell itself; avoid duplicate coplanar sides.
        if (!neighbor || neighbor.kind === 'pit' || neighbor.elevation >= cell.elevation - 1e-7) continue;
        pushSide(solid, edge, cell.elevation, neighbor.elevation, sideColor);
      }
      continue;
    }

    const bottom = cell.elevation - cell.pitDepth;
    pushHorizontal(solid, cell, bottom, 0.04, color);
    const wallColor = new THREE.Color(0x334155);
    for (const edge of cellEdges.get(cell.id) ?? []) {
      pushSide(solid, edge, cell.elevation, bottom, wallColor);
    }
    if (cell.liquid) {
      pushHorizontal(
        liquid,
        cell,
        cell.liquid.surfaceElevation,
        Math.min(0.14, (cell.maxX - cell.minX) * 0.07, (cell.maxY - cell.minY) * 0.07),
        new THREE.Color(cell.liquid.kind === 'water' ? 0x1685d1 : 0xf97316),
      );
    }
  }
  return { solid: makeGeometry(solid), liquid: makeGeometry(liquid) };
}
