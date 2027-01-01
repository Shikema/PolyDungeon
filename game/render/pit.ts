// Presentation-only terrain pits for the Three.js renderer.
//
// This module consumes ViewZone data only. It never imports MapRuntime, World,
// actors, collision, liquid damage or respawn rules. The map runtime remains the
// authority for pit geometry and liquid behavior; this file only cuts a visual
// opening in the floor and draws recessed walls/bottom/liquid surfaces.

import * as THREE from 'three';
import type { ViewZone } from '../view-state.js';

export type PitFootprint =
  | { kind: 'rect'; minX: number; minY: number; maxX: number; maxY: number }
  | { kind: 'circle'; x: number; y: number; radius: number };

export interface PitPresentation {
  zone: ViewZone;
  footprint: PitFootprint;
}

/** Return only pits whose footprint can be cut cleanly into the arena floor. */
export function pitPresentations(zones: ViewZone[]): PitPresentation[] {
  const presentations: PitPresentation[] = [];
  for (const zone of zones) {
    if (zone.color !== 'pit') continue;
    const scale = Math.max(0.001, zone.scale ?? 1);
    const x = zone.offset?.x ?? 0;
    const y = zone.offset?.y ?? 0;
    if (zone.shape.shape === 'aabb') {
      // Authored map pits are axis-aligned. Rotated decorative pits keep the old
      // generic zone path rather than producing an incorrect floor hole.
      if (Math.abs(zone.shape.rotationDeg ?? 0) > 1e-6) continue;
      const w = zone.shape.w * scale;
      const h = zone.shape.h * scale;
      if (w <= 0 || h <= 0) continue;
      presentations.push({
        zone,
        footprint: { kind: 'rect', minX: x - w / 2, minY: y - h / 2, maxX: x + w / 2, maxY: y + h / 2 },
      });
    } else if (zone.shape.shape === 'circle') {
      const radius = (zone.radius > 0 ? zone.radius : zone.shape.radius) * scale;
      if (radius <= 0) continue;
      presentations.push({ zone, footprint: { kind: 'circle', x, y, radius } });
    }
  }
  return presentations;
}

export function pitPresentationKey(presentation: PitPresentation): string {
  const { zone, footprint } = presentation;
  return JSON.stringify({
    footprint,
    depth: zone.depth ?? 0.65,
    rimElevation: zone.rimElevation ?? 0,
    liquid: zone.liquid ? {
      kind: zone.liquid.kind,
      depth: zone.liquid.depth,
      surfaceElevation: zone.liquid.surfaceElevation,
    } : null,
  });
}

/**
 * Build an arena floor with real holes. ShapeGeometry is authored in XY and the
 * renderer rotates it onto XZ; negating the map Y coordinate preserves world Z.
 */
export function makeFloorGeometry(w: number, h: number, pits: PitFootprint[]): THREE.ShapeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, -h / 2);
  shape.lineTo(w / 2, -h / 2);
  shape.lineTo(w / 2, h / 2);
  shape.lineTo(-w / 2, h / 2);
  shape.closePath();
  for (const pit of pits) {
    const hole = new THREE.Path();
    if (pit.kind === 'rect') {
      // Opposite winding to the outer shape keeps the hole triangulation stable.
      hole.moveTo(pit.minX, -pit.minY);
      hole.lineTo(pit.maxX, -pit.minY);
      hole.lineTo(pit.maxX, -pit.maxY);
      hole.lineTo(pit.minX, -pit.maxY);
    } else {
      hole.absarc(pit.x, -pit.y, pit.radius, 0, Math.PI * 2, true);
    }
    hole.closePath();
    shape.holes.push(hole);
  }
  return new THREE.ShapeGeometry(shape, 32);
}

function subtractIntervals(
  start: number,
  end: number,
  cuts: Array<[number, number]>,
): Array<[number, number]> {
  let segments: Array<[number, number]> = [[start, end]];
  for (const [cutStart, cutEnd] of cuts) {
    const next: Array<[number, number]> = [];
    for (const [segmentStart, segmentEnd] of segments) {
      if (cutEnd <= segmentStart || cutStart >= segmentEnd) {
        next.push([segmentStart, segmentEnd]);
        continue;
      }
      if (cutStart > segmentStart) next.push([segmentStart, Math.min(cutStart, segmentEnd)]);
      if (cutEnd < segmentEnd) next.push([Math.max(cutEnd, segmentStart), segmentEnd]);
    }
    segments = next;
  }
  return segments.filter(([a, b]) => b - a > 1e-6);
}

function gridCuts(pits: PitFootprint[], vertical: boolean, line: number): Array<[number, number]> {
  const cuts: Array<[number, number]> = [];
  for (const pit of pits) {
    if (pit.kind === 'rect') {
      if (vertical && line > pit.minX && line < pit.maxX) cuts.push([pit.minY, pit.maxY]);
      if (!vertical && line > pit.minY && line < pit.maxY) cuts.push([pit.minX, pit.maxX]);
      continue;
    }
    const distance = vertical ? line - pit.x : line - pit.y;
    if (Math.abs(distance) >= pit.radius) continue;
    const half = Math.sqrt(Math.max(0, pit.radius * pit.radius - distance * distance));
    cuts.push(vertical ? [pit.y - half, pit.y + half] : [pit.x - half, pit.x + half]);
  }
  return cuts;
}

/** Grid lines are clipped at pit openings instead of floating across the water. */
export function makeGridVertices(w: number, h: number, pits: PitFootprint[]): number[] {
  const vertices: number[] = [];
  const spacing = 4;
  const minX = -w / 2;
  const maxX = w / 2;
  const minY = -h / 2;
  const maxY = h / 2;
  for (let x = Math.ceil(minX / spacing) * spacing; x <= maxX; x += spacing) {
    for (const [a, b] of subtractIntervals(minY, maxY, gridCuts(pits, true, x))) {
      vertices.push(x, 0.006, a, x, 0.006, b);
    }
  }
  for (let y = Math.ceil(minY / spacing) * spacing; y <= maxY; y += spacing) {
    for (const [a, b] of subtractIntervals(minX, maxX, gridCuts(pits, false, y))) {
      vertices.push(a, 0.006, y, b, 0.006, y);
    }
  }
  return vertices;
}

function makePitOutline(footprint: PitFootprint): THREE.BufferGeometry {
  const points: THREE.Vector3[] = [];
  if (footprint.kind === 'rect') {
    points.push(
      new THREE.Vector3(-0.5, 0, -0.5),
      new THREE.Vector3(0.5, 0, -0.5),
      new THREE.Vector3(0.5, 0, 0.5),
      new THREE.Vector3(-0.5, 0, 0.5),
    );
  } else {
    for (let i = 0; i < 64; i++) {
      const angle = (i / 64) * Math.PI * 2;
      points.push(new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)));
    }
  }
  return new THREE.BufferGeometry().setFromPoints(points);
}

function liquidColor(kind: string): number {
  if (kind === 'water') return 0x0ea5e9;
  if (kind === 'lava') return 0xf97316;
  return 0x64748b;
}

export interface PitVisual {
  group: THREE.Group;
  key: string;
  bottom: THREE.Mesh;
  liquid: THREE.Mesh | null;
  liquidMaterial: THREE.MeshStandardMaterial | null;
  liquidEdge: THREE.LineLoop | null;
  walls: THREE.Mesh[];
  rim: THREE.LineLoop;
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
}

export function createPitVisual(presentation: PitPresentation): PitVisual {
  const { zone, footprint } = presentation;
  const group = new THREE.Group();
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const trackGeometry = <T extends THREE.BufferGeometry>(geometry: T): T => {
    geometries.add(geometry);
    return geometry;
  };
  const trackMaterial = <T extends THREE.Material>(material: T): T => {
    materials.add(material);
    return material;
  };

  const surfaceGeometry = trackGeometry(
    footprint.kind === 'rect' ? new THREE.PlaneGeometry(1, 1) : new THREE.CircleGeometry(1, 40),
  );
  const bottomMaterial = trackMaterial(new THREE.MeshStandardMaterial({
    color: zone.liquid ? 0x082f49 : 0x111827,
    roughness: 0.95,
    side: THREE.DoubleSide,
  }));
  const bottom = new THREE.Mesh(surfaceGeometry, bottomMaterial);
  bottom.rotation.x = -Math.PI / 2;
  group.add(bottom);

  let liquid: THREE.Mesh | null = null;
  let liquidMaterial: THREE.MeshStandardMaterial | null = null;
  if (zone.liquid) {
    liquidMaterial = trackMaterial(new THREE.MeshStandardMaterial({
      color: liquidColor(zone.liquid.kind),
      emissive: zone.liquid.kind === 'water' ? 0x082f49 : 0x431407,
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.82,
      roughness: 0.18,
      metalness: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    }));
    liquid = new THREE.Mesh(surfaceGeometry, liquidMaterial);
    liquid.rotation.x = -Math.PI / 2;
    liquid.renderOrder = 3;
    group.add(liquid);
  }

  let walls: THREE.Mesh[] = [];
  if (footprint.kind === 'rect') {
    const wallGeometry = trackGeometry(new THREE.BoxGeometry(1, 1, 1));
    const wallMaterial = trackMaterial(new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.88,
      side: THREE.DoubleSide,
    }));
    walls = Array.from({ length: 4 }, () => {
      const wall = new THREE.Mesh(wallGeometry, wallMaterial);
      group.add(wall);
      return wall;
    });
  } else {
    const wallGeometry = trackGeometry(new THREE.CylinderGeometry(1, 1, 1, 40, 1, true));
    const wallMaterial = trackMaterial(new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.88,
      side: THREE.DoubleSide,
    }));
    const wall = new THREE.Mesh(wallGeometry, wallMaterial);
    group.add(wall);
    walls = [wall];
  }

  const outlineGeometry = trackGeometry(makePitOutline(footprint));
  const rimMaterial = trackMaterial(new THREE.LineBasicMaterial({
    color: 0x64748b,
    transparent: true,
    opacity: 0.9,
  }));
  const rim = new THREE.LineLoop(outlineGeometry, rimMaterial);
  rim.renderOrder = 4;
  group.add(rim);

  let liquidEdge: THREE.LineLoop | null = null;
  if (zone.liquid) {
    const edgeMaterial = trackMaterial(new THREE.LineBasicMaterial({
      color: zone.liquid.kind === 'water' ? 0x67e8f9 : liquidColor(zone.liquid.kind),
      transparent: true,
      opacity: 0.72,
    }));
    liquidEdge = new THREE.LineLoop(outlineGeometry, edgeMaterial);
    liquidEdge.renderOrder = 5;
    group.add(liquidEdge);
  }

  group.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line) child.frustumCulled = false;
  });
  return {
    group,
    key: pitPresentationKey(presentation),
    bottom,
    liquid,
    liquidMaterial,
    liquidEdge,
    walls,
    rim,
    geometries,
    materials,
  };
}

function setSurfaceScale(mesh: THREE.Mesh, footprint: PitFootprint, factor = 1): void {
  if (footprint.kind === 'rect') {
    const w = (footprint.maxX - footprint.minX) * factor;
    const h = (footprint.maxY - footprint.minY) * factor;
    mesh.scale.set(w, h, 1);
  } else {
    mesh.scale.set(footprint.radius * factor, footprint.radius * factor, 1);
  }
}

function setOutlineScale(line: THREE.LineLoop, footprint: PitFootprint, factor = 1): void {
  if (footprint.kind === 'rect') {
    line.scale.set((footprint.maxX - footprint.minX) * factor, 1, (footprint.maxY - footprint.minY) * factor);
  } else {
    line.scale.set(footprint.radius * factor, 1, footprint.radius * factor);
  }
}

export function updatePitVisual(
  visual: PitVisual,
  presentation: PitPresentation,
  timeMs: number,
  noFlashing = false,
): void {
  const { zone, footprint } = presentation;
  const centerX = footprint.kind === 'rect' ? (footprint.minX + footprint.maxX) / 2 : footprint.x;
  const centerY = footprint.kind === 'rect' ? (footprint.minY + footprint.maxY) / 2 : footprint.y;
  visual.group.position.set(centerX, 0, centerY);

  // Compress only the visual depth for readable 2.5D framing; canonical depth,
  // liquid surface metadata and liquid physics remain untouched in MapRuntime.
  const canonicalDepth = Math.max(0.001, zone.depth ?? 0.65);
  const depth = Math.min(1.25, canonicalDepth);
  const rim = zone.rimElevation ?? 0;
  const bottomY = rim - depth;
  visual.bottom.position.y = bottomY + 0.015;
  setSurfaceScale(visual.bottom, footprint);
  (visual.bottom.material as THREE.MeshStandardMaterial).color.setHex(zone.liquid ? 0x082f49 : 0x111827);

  if (zone.liquid && visual.liquid && visual.liquidMaterial && visual.liquidEdge) {
    const surface = Math.min(
      rim - 0.025,
      rim - depth + (Math.max(0, zone.liquid.depth) / canonicalDepth) * depth,
    );
    const wave = noFlashing ? 0 : Math.sin(timeMs / 180 + centerX * 0.7 + centerY * 0.4) * 0.012;
    visual.liquid.visible = true;
    visual.liquid.position.y = surface + wave;
    setSurfaceScale(visual.liquid, footprint, 0.94);
    visual.liquidMaterial.opacity = noFlashing ? 0.78 : 0.78 + Math.sin(timeMs / 240) * 0.05;
    visual.liquidEdge.visible = true;
    visual.liquidEdge.position.y = surface + wave + 0.012;
    setOutlineScale(visual.liquidEdge, footprint, 0.94);
  } else {
    if (visual.liquid) visual.liquid.visible = false;
    if (visual.liquidEdge) visual.liquidEdge.visible = false;
  }

  if (footprint.kind === 'rect') {
    const w = footprint.maxX - footprint.minX;
    const h = footprint.maxY - footprint.minY;
    const thickness = Math.min(0.12, Math.min(w, h) * 0.08);
    const specs: Array<{ scale: [number, number, number]; position: [number, number, number] }> = [
      { scale: [w, depth, thickness], position: [0, rim - depth / 2, -h / 2] },
      { scale: [w, depth, thickness], position: [0, rim - depth / 2, h / 2] },
      { scale: [thickness, depth, h], position: [-w / 2, rim - depth / 2, 0] },
      { scale: [thickness, depth, h], position: [w / 2, rim - depth / 2, 0] },
    ];
    visual.walls.forEach((wall, index) => {
      const spec = specs[index];
      wall.scale.set(...spec.scale);
      wall.position.set(...spec.position);
    });
  } else if (visual.walls[0]) {
    visual.walls[0].scale.set(footprint.radius, depth, footprint.radius);
    visual.walls[0].position.y = rim - depth / 2;
  }

  visual.rim.position.y = rim + 0.025;
  setOutlineScale(visual.rim, footprint);
}

export function disposePitVisual(visual: PitVisual): void {
  for (const geometry of visual.geometries) geometry.dispose();
  for (const material of visual.materials) material.dispose();
  visual.group.clear();
}
