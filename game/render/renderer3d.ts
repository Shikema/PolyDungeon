// game/render/renderer3d.ts
// three.js 3D render adapter (WebGL2). Consumes ONLY a ViewState (map-agnostic) and
// draws legacy colored cubes plus optional data-only primitive assemblies. Zero combat logic.
//
// Readability: attack zones are MMO-style shapes — circles (danger expands with
// telegraph progress, safe circles fixed), cones, rings, capsules (line/corridor) and
// rectangles, all optionally rotated. Circle zones use their own pooled meshes; any
// other shape is built into a cached unit geometry and drawn by a freeform pool.
// Performance: legacy actors share one InstancedMesh; assemblies use one pool per shape.

import * as THREE from 'three';
import type { ZoneShape } from '../../engine/core/definitions.js';
import type { EnemyPartShape, EnemyProceduralMesh } from '../../engine/core/assembly.js';
import { createProceduralMeshGeometry } from './procedural-mesh.js';
import { actorHpBarColor, actorHpBarRatio } from '../actor-label.js';
import { isActorHpBarViewActor, isTargetViewActor, isViewNoFlashing, viewActorModelParts } from '../view-state.js';
import type { ViewActor, ViewLabel, ViewState, ViewTerrainCell, ViewZone } from '../view-state.js';
import { visibleEnemyAbilityCues } from '../enemy-presentation.js';
import {
  enemyAnimationPhase,
  enemyWholeActorMotion,
} from '../procedural-animation.js';
import { buildTerrainGeometries } from './terrain-geometry.js';
import { feedbackEntries } from '../feedback-view.js';
import { CAMERA_DISTANCE_DEFAULT, cameraOffset, sanitizeCameraDistance } from './camera-settings.js';
import {
  createPitVisual,
  disposePitVisual,
  makeFloorGeometry,
  makeGridVertices,
  pitPresentationKey,
  pitPresentations,
  updatePitVisual,
  type PitFootprint,
  type PitPresentation,
  type PitVisual,
} from './pit.js';

const COLOR_DANGER = 0xef4444;
const COLOR_SAFE = 0x22c55e;
const COLOR_SLOW = 0x38bdf8;
const COLOR_BURN = 0xf97316;
const COLOR_IDEAS = 0x64748b;
const COLOR_PORTAL = 0xa78bfa;
const COLOR_PIT = 0x020617;

/** Draw priority: static fields < danger footprint < danger fill < safe zones. */
function zoneOrder(kind: string, outline: boolean | undefined): number {
  if (kind === 'link') return 40;
  if (kind === 'portal') return 35;
  if (kind === 'pit') return 5;
  if (kind === 'safe') return 30;
  if (kind === 'danger') return outline === false ? 20 : 10;
  return 0;
}

function zoneColor(kind: string): number {
  switch (kind) {
    case 'danger':
      return COLOR_DANGER;
    case 'safe':
      return COLOR_SAFE;
    case 'status-slow':
      return COLOR_SLOW;
    case 'status-burn':
      return COLOR_BURN;
    case 'ideas':
      return COLOR_IDEAS;
    case 'link':
      return 0x93c5fd;
    case 'portal':
      return COLOR_PORTAL;
    case 'pit':
      return COLOR_PIT;
    default:
      return 0x64748b;
  }
}

function makeCircleZone() {
  const fillMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.2, depthWrite: false });
  const group = new THREE.Group();
  const fillGeo = new THREE.CircleGeometry(1, 64);
  const fillMesh = new THREE.Mesh(fillGeo, fillMat);
  fillMesh.rotation.x = -Math.PI / 2;
  const ringGeo = new THREE.RingGeometry(1, 1.035, 64);
  const ringMesh = new THREE.Mesh(ringGeo, fillMat);
  ringMesh.rotation.x = -Math.PI / 2;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
  }
  const innerMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.98, depthWrite: false });
  const innerMesh = new THREE.Mesh(fillGeo, innerMat);
  innerMesh.rotation.x = -Math.PI / 2;
  innerMesh.position.y = 0.003;
  innerMesh.visible = false;
  const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 });
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
  group.add(fillMesh, ringMesh, innerMesh, line);
  group.visible = false;
  return { group, fillMesh, ringMesh, innerMesh, innerMat, line };
}

/**
 * Freeform zone slot: draws ANY non-circle ZoneShape from a cached geometry.
 * Geometry is built in the XZ ground plane at true world size (x → right, z → down).
 */
function makeShapeZone() {
  // DoubleSide: the custom fill triangulations (cone fan, ring strips, capsule) have
  // mixed winding per segment — backface culling would drop half of the fill.
  const fillMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 });
  const innerFillMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.98, depthWrite: false, side: THREE.DoubleSide });
  const group = new THREE.Group();
  const fill = new THREE.Mesh(new THREE.BufferGeometry(), fillMat);
  const innerFill = new THREE.Mesh(new THREE.BufferGeometry(), innerFillMat);
  innerFill.position.y = 0.003;
  innerFill.visible = false;
  const edge = new THREE.LineSegments(new THREE.BufferGeometry(), edgeMat);
  group.add(fill, innerFill, edge);
  group.visible = false;
  return { group, fillMat, edgeMat, innerFillMat, fill, innerFill, edge, key: '' };
}

interface ShapeGeo {
  fill: THREE.BufferGeometry;
  edge: THREE.BufferGeometry;
}

function buildZoneGeometry(shape: ZoneShape): ShapeGeo {
  const fillVerts: number[] = [];
  const edgeVerts: number[] = [];
  const pushTri = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number): void => {
    fillVerts.push(ax, 0, az, bx, 0, bz, cx, 0, cz);
  };
  const pushEdge = (ax: number, az: number, bx: number, bz: number): void => {
    edgeVerts.push(ax, 0, az, bx, 0, bz);
  };
  if (shape.shape === 'aabb') {
    const hw = shape.w / 2;
    const hh = shape.h / 2;
    pushTri(-hw, -hh, hw, -hh, hw, hh);
    pushTri(-hw, -hh, hw, hh, -hw, hh);
    pushEdge(-hw, -hh, hw, -hh);
    pushEdge(hw, -hh, hw, hh);
    pushEdge(hw, hh, -hw, hh);
    pushEdge(-hw, hh, -hw, -hh);
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fillVerts, 3));
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
    return { fill: fg, edge: eg };
  }
  if (shape.shape === 'cone') {
    const half = (shape.angleDeg * Math.PI) / 360;
    const steps = Math.max(8, Math.ceil(shape.angleDeg / 4));
    let prevX = Math.cos(-half) * shape.radius;
    let prevZ = Math.sin(-half) * shape.radius;
    for (let i = 1; i <= steps; i++) {
      const a = -half + (i / steps) * half * 2;
      const x = Math.cos(a) * shape.radius;
      const z = Math.sin(a) * shape.radius;
      pushTri(0, 0, prevX, prevZ, x, z);
      pushEdge(prevX, prevZ, x, z);
      prevX = x;
      prevZ = z;
    }
    pushEdge(0, 0, Math.cos(-half) * shape.radius, Math.sin(-half) * shape.radius);
    pushEdge(0, 0, Math.cos(half) * shape.radius, Math.sin(half) * shape.radius);
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fillVerts, 3));
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
    return { fill: fg, edge: eg };
  }
  if (shape.shape === 'ring') {
    const segs = 72;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const i0x = Math.cos(a0) * shape.innerRadius;
      const i0z = Math.sin(a0) * shape.innerRadius;
      const i1x = Math.cos(a1) * shape.innerRadius;
      const i1z = Math.sin(a1) * shape.innerRadius;
      const o0x = Math.cos(a0) * shape.outerRadius;
      const o0z = Math.sin(a0) * shape.outerRadius;
      const o1x = Math.cos(a1) * shape.outerRadius;
      const o1z = Math.sin(a1) * shape.outerRadius;
      pushTri(i0x, i0z, o0x, o0z, o1x, o1z);
      pushTri(i0x, i0z, o1x, o1z, i1x, i1z);
      pushEdge(i0x, i0z, i1x, i1z);
      pushEdge(o0x, o0z, o1x, o1z);
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fillVerts, 3));
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
    return { fill: fg, edge: eg };
  }
  if (shape.shape === 'bar') {
    // One strip through the center along +x, filled as a single quad.
    const hl = shape.length / 2;
    const hw = shape.width / 2;
    pushTri(-hl, -hw, hl, -hw, hl, hw);
    pushTri(-hl, -hw, hl, hw, -hl, hw);
    pushEdge(-hl, -hw, hl, -hw);
    pushEdge(hl, -hw, hl, hw);
    pushEdge(hl, hw, -hl, hw);
    pushEdge(-hl, hw, -hl, -hw);
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fillVerts, 3));
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
    return { fill: fg, edge: eg };
  }
  if (shape.shape === 'cross') {
    // Plus sign: two perpendicular bars through the center. Filled as two quads; the
    // outline is the 12-edge perimeter of the plus polygon (no inner lines).
    const hl = shape.length / 2;
    const hw = shape.width / 2;
    // horizontal bar (x ∈ [-hl, hl], z ∈ [-hw, hw])
    pushTri(-hl, -hw, hl, -hw, hl, hw);
    pushTri(-hl, -hw, hl, hw, -hl, hw);
    // vertical bar (x ∈ [-hw, hw], z ∈ [-hl, hl])
    pushTri(-hw, -hl, hw, -hl, hw, hl);
    pushTri(-hw, -hl, hw, hl, -hw, hl);
    const per: Array<[number, number]> = [
      [hw, -hl], [hw, -hw], [hl, -hw], [hl, hw], [hw, hw], [hw, hl],
      [-hw, hl], [-hw, hw], [-hl, hw], [-hl, -hw], [-hw, -hw], [-hw, -hl],
    ];
    for (let i = 0; i < per.length; i++) {
      const [ax, az] = per[i];
      const [bx, bz] = per[(i + 1) % per.length];
      pushEdge(ax, az, bx, bz);
    }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fillVerts, 3));
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
    return { fill: fg, edge: eg };
  }
  // capsule along +x: half-width = width / 2 (shape is narrowed to 'line' here)
  if (shape.shape !== 'line') return { fill: new THREE.BufferGeometry(), edge: new THREE.BufferGeometry() };
  const hw = shape.width / 2;
  const L = shape.length;
  const capSegs = 10;
  // rounded rectangle strip: sample left cap, then right cap
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= capSegs; i++) {
    const a = Math.PI / 2 + (i / capSegs) * Math.PI; // bottom→top around left cap
    pts.push([Math.cos(a) * hw, Math.sin(a) * hw]);
  }
  for (let i = 0; i <= capSegs; i++) {
    const a = -Math.PI / 2 + (i / capSegs) * Math.PI; // bottom→top around right cap
    pts.push([L + Math.cos(a) * hw, Math.sin(a) * hw]);
  }
  // triangle fan from center of the capsule
  const cxm = L / 2;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    pushTri(cxm, 0, x0, z0, x1, z1);
    pushEdge(x0, z0, x1, z1);
  }
  const fg = new THREE.BufferGeometry();
  fg.setAttribute('position', new THREE.Float32BufferAttribute(fillVerts, 3));
  const eg = new THREE.BufferGeometry();
  eg.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
  return { fill: fg, edge: eg };
}

function shapeKey(z: ZoneShape): string {
  switch (z.shape) {
    case 'aabb':
      return `aabb:${z.w}x${z.h}`;
    case 'cone':
      return `cone:${z.radius}:${z.angleDeg}`;
    case 'ring':
      return `ring:${z.innerRadius}:${z.outerRadius}`;
    case 'line':
      return `line:${z.length}:${z.width}`;
    case 'cross':
      return `cross:${z.length}:${z.width}`;
    case 'bar':
      return `bar:${z.length}:${z.width}`;
    default:
      return 'circle';
  }
}

interface LabelDescriptor {
  text: string;
  x: number;
  y: number;
  color: string;
  size: number;
}

function zoneLabelRadius(zone: ViewZone): number {
  if (zone.shape.shape === 'circle') return zone.radius > 0 ? zone.radius : zone.shape.radius;
  if (zone.shape.shape === 'aabb') return zone.shape.h / 2;
  if (zone.shape.shape === 'ring') return zone.shape.outerRadius;
  if (zone.shape.shape === 'cone') return zone.shape.radius;
  return 1.5;
}

function zoneCssColor(zone: ViewZone): string {
  return `#${zoneColor(zone.color).toString(16).padStart(6, '0')}`;
}

/** Collect both explicit scene labels and labels attached to map zones/portals. */
function labelDescriptors(_view: ViewState): LabelDescriptor[] {
  // All text labels use the compact DOM pool below. Keeping large world-space
  // sprites here made edge labels clip and cover the play field.
  return [];
}

function labelDescriptor(label: ViewLabel): LabelDescriptor {
  return {
    text: label.text,
    x: label.x,
    y: label.y,
    color: label.color ?? '#e2e8f0',
    size: label.size ?? 1,
  };
}

function makeLabelSprite(label: LabelDescriptor): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas2D context unavailable for map labels');
  const font = '700 44px system-ui, sans-serif';
  context.font = font;
  const width = Math.max(64, Math.ceil(context.measureText(label.text).width) + 32);
  const height = 72;
  canvas.width = width;
  canvas.height = height;
  context.font = font;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineWidth = 6;
  context.strokeStyle = 'rgba(2, 6, 23, 0.92)';
  context.strokeText(label.text, width / 2, height / 2);
  context.fillStyle = label.color;
  context.fillText(label.text, width / 2, height / 2);

  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(label.size * (width / height), label.size, 1);
  sprite.position.set(label.x, 0.35, label.y);
  sprite.renderOrder = 1000;
  sprite.frustumCulled = false;
  return sprite;
}

interface ActorAnchor {
  /** Three.js world coordinates: x, vertical y, planar z. */
  x: number;
  y: number;
  z: number;
}

function actorHpBarAnchor(actor: ViewActor, noFlashing = false, timeMs = 0): ActorAnchor {
  // Keep bars and sigils above the same pulsing/moving model used by the actor renderer.
  const pulse = actor.alive && !noFlashing ? Math.max(0, Math.min(1, actor.pulse ?? 0)) : 0;
  const planarScale = actor.alive ? 1 + pulse * 0.18 : 0.5;
  const verticalScale = actor.alive ? 1 + pulse * 0.18 : 0.12;
  const cast = actor.patternCast ?? actor.cast;
  const hasEnemyMotion = actor.motion !== undefined || cast !== undefined;
  const whole = hasEnemyMotion
    ? enemyWholeActorMotion(actor.motion, actor.alive ? cast : undefined, timeMs, noFlashing, enemyAnimationPhase(actor.id))
    : undefined;
  const offsetX = whole?.offset.x ?? 0;
  const offsetY = whole?.offset.y ?? 0;
  if (actor.groundZone) {
    return { x: actor.x + offsetX, y: (actor.z ?? 0) + 0.2 + (whole?.offset.z ?? 0), z: actor.y + offsetY };
  }
  const modelParts = viewActorModelParts(actor);
  if (modelParts) {
    // Assembly adapters have already applied whole-actor motion to part offsets/sizes.
    const top = Math.max(...modelParts.map((part) => part.offset.z + part.size.z / 2)) * verticalScale;
    return {
      x: actor.x + offsetX * planarScale,
      y: (actor.z ?? 0) + top,
      z: actor.y + offsetY * planarScale,
    };
  }
  const baseHeight = actor.kind === 'boss' ? 1.6 : actor.kind === 'elite' ? 1.2 : actor.kind === 'player' ? 0.8 : 0.7;
  const top = baseHeight * verticalScale * (whole?.scale.z ?? 1) + (whole?.offset.z ?? 0);
  return { x: actor.x + offsetX, y: (actor.z ?? 0) + top, z: actor.y + offsetY };
}

function abilityCuesForActor(actor: ViewActor, timeMs: number) {
  if (actor.kind === 'player') return [];
  return visibleEnemyAbilityCues(actor.abilityCues, {
    activeCueId: actor.activeCueId,
    activePatternId: actor.patternCast?.patternId,
    activeAbilityId: actor.patternCast?.abilityId ?? actor.cast?.abilityId,
    timeMs,
    // A boss kit can contain twenty patterns. Show the active/rotating pair rather
    // than a row of unexplained icons; names are supplied by the world overlay.
    limit: actor.kind === 'boss' || actor.kind === 'elite' ? 2 : 4,
  });
}

interface WorldLabelDescriptor {
  id: string;
  text: string;
  detail?: string;
  x: number;
  y: number;
  z: number;
  color: string;
  kind: 'ground' | 'cast' | 'combat' | 'cue';
  offsetPx: number;
  offsetXPx?: number;
  enemy?: boolean;
}

function cssColor(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

function readableId(id: string | undefined, fallback = 'ACTION'): string {
  const value = (id ?? fallback).replace(/[_-]+/g, ' ').trim().toUpperCase();
  return value.length > 28 ? `${value.slice(0, 27)}…` : value || fallback;
}

/**
 * Small DOM labels complement the WebGL geometry. They are presentation-only and
 * use the same ViewState as the canvas, so no combat or scene state is duplicated.
 */
function worldLabelDescriptors(view: ViewState, noFlashing: boolean): WorldLabelDescriptor[] {
  const actors = [...view.actors, ...(view.groundMarkers ?? [])];
  const byId = new Map(actors.map((actor) => [actor.id, actor] as const));
  const nameFor = (id: string): string => {
    if (id === 'player' || id === 'hero' || id === 'world_hero') return 'HERO';
    const actor = byId.get(id);
    if (!actor) return readableId(id, id);
    if (actor.kind === 'player') return 'HERO';
    return readableId(actor.displayName ?? actor.name ?? actor.id, actor.kind.toUpperCase());
  };
  const descriptors: WorldLabelDescriptor[] = [];

  // Ground effects get a semantic name and category, not just an abstract sigil.
  for (const marker of (view.groundMarkers ?? []).slice(0, 8)) {
    if (!marker.alive) continue;
    const cue = abilityCuesForActor(marker, noFlashing ? 0 : view.timeMs)[0];
    descriptors.push({
      id: `ground_${marker.id}`,
      text: `${nameFor(marker.id)} · ${cue ? readableId(cue.kind, 'EFFECT') : 'GROUND EFFECT'}`,
      x: marker.x,
      y: (marker.z ?? 0) + 0.35,
      z: marker.y,
      color: cssColor(cue?.color ?? marker.color),
      kind: 'ground',
      offsetPx: 48,
    });
  }

  // Static zone names use the same bounded, screen-clamped labels. Off-screen zone
  // centres are skipped instead of producing clipped text at the viewport edge.
  const namedZones = view.zones.filter((zone) => zone.label && zone.color !== 'pit').slice(0, 4);
  for (const zone of namedZones) {
    const offset = zone.offset ?? { x: 0, y: 0 };
    descriptors.push({
      id: `zone_${zone.label}`,
      text: zone.label!,
      x: offset.x,
      y: (zone.elevation ?? 0) + 0.3,
      z: offset.y - Math.min(2.5, zoneLabelRadius(zone) * 0.35),
      color: zoneCssColor(zone),
      kind: 'ground',
      offsetPx: 18,
    });
  }

  for (const label of (view.labels ?? []).slice(0, 4)) {
    descriptors.push({
      id: `scene_${label.text}`,
      text: label.text,
      x: label.x,
      y: 0.35,
      z: label.y,
      color: label.color ?? '#e2e8f0',
      kind: 'ground',
      offsetPx: 12,
    });
  }

  // A live cast names the actor, action and stage. This is especially important for
  // boss patterns whose floor shape alone does not say what is about to happen.
  for (const actor of view.actors.slice(0, 12)) {
    if (!actor.alive) continue;
    const cast = actor.patternCast ?? actor.cast;
    const isBoss = actor.kind === 'boss' || actor.kind === 'elite';
    if (!cast && !isBoss) continue;
    const cues = abilityCuesForActor(actor, noFlashing ? 0 : view.timeMs);
    const cue = cues.find((candidate) => candidate.id === actor.activeCueId) ?? cues[0];
    const action = actor.patternCast?.patternId ?? actor.cast?.abilityId;
    const anchor = actorHpBarAnchor(actor, noFlashing, view.timeMs);
    const anchorFields = { x: anchor.x, y: anchor.y, z: anchor.z };
    if (!cast && isBoss) {
      // Large kits would otherwise become an unreadable row of coloured sigils.
      // Keep the actor name and the two currently visible abilities as named cues.
      descriptors.push({
        id: `actor_${actor.id}`,
        text: nameFor(actor.id),
        ...anchorFields,
        color: cssColor(actor.color),
        kind: 'cue',
        offsetPx: 76,
      });
      cues.forEach((item, index) => {
        descriptors.push({
          id: `cue_${actor.id}_${item.id}`,
          text: readableId(item.abilityId ?? item.patternId ?? item.id, item.kind.toUpperCase()),
          ...anchorFields,
          color: cssColor(item.color),
          kind: 'cue',
          offsetPx: 30,
          offsetXPx: (index - (cues.length - 1) / 2) * 62,
        });
      });
      continue;
    }
    descriptors.push({
      id: `cast_${actor.id}`,
      text: `${nameFor(actor.id)} · ${readableId(action)}`,
      detail: `${(actor.patternCast?.stage ?? 'active').toUpperCase()} · ${(Math.max(0, cast?.remainingMs ?? 0) / 1000).toFixed(1)}s`,
      ...anchorFields,
      color: cssColor(cue?.color ?? 0xfbbf24),
      kind: 'cast',
      offsetPx: 76,
    });
  }

  // Damage and activation labels include attribution in words as well as the existing
  // ring/line shapes. Limit the pool so a busy fight remains legible.
  const entries = feedbackEntries(view).slice(0, 6);
  entries.forEach((feedback, index) => {
    const target = byId.get(feedback.targetId);
    const anchor = target
      ? actorHpBarAnchor(target, noFlashing, view.timeMs)
      : { x: feedback.x, y: (feedback.z ?? 0) + 1, z: feedback.y };
    const sourceName = nameFor(feedback.sourceId);
    const targetName = nameFor(feedback.targetId);
    const source = byId.get(feedback.sourceId);
    const primary = feedback.amount !== undefined
      ? `-${Math.round(feedback.amount)}`
      : feedback.eventKind === 'activation'
        ? readableId(feedback.abilityId, 'CAST')
        : readableId(feedback.eventKind, 'HIT');
    const ability = feedback.abilityId && feedback.amount !== undefined
      ? ` · ${readableId(feedback.abilityId)}`
      : '';
    descriptors.push({
      id: `feedback_${feedback.id}`,
      text: primary,
      detail: `${sourceName} → ${targetName}${ability}${feedback.lethal ? ' · KILL' : ''}`,
      x: anchor.x,
      y: anchor.y,
      z: anchor.z,
      color: cssColor(feedback.color),
      kind: 'combat',
      offsetPx: 104 + (index % 2) * 22,
      enemy: source?.kind !== 'player',
    });
  });
  return descriptors;
}

export type RendererQualityProfile = 'normal' | 'low';

export interface Renderer3DOptions {
  /** User-controlled multiplier for the automatically fitted camera distance. */
  distance?: number;
  /** Presentation-only quality preset; simulation and canonical state are unchanged. */
  qualityProfile?: RendererQualityProfile;
}

export interface Renderer3D {
  resize(): void;
  render(view: ViewState): void;
  setCameraDistance(distance: number): void;
  getCameraDistance(): number;
  getCameraPosition(): { x: number; y: number; z: number };
  setQualityProfile(profile: RendererQualityProfile): void;
  getQualityProfile(): RendererQualityProfile;
  dispose(): void;
}

const ZONE_POOL = 12; // max simultaneous circles
const RECT_POOL = 16; // max simultaneous non-circle shapes (static zones + danger + fills)

export function createRenderer3D(
  canvas: HTMLCanvasElement,
  options: Renderer3DOptions = {},
): Renderer3D {
  let qualityProfile: RendererQualityProfile = options.qualityProfile ?? 'normal';
  const maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: qualityProfile !== 'low',
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(qualityProfile === 'low' ? 1 : maxPixelRatio);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0f1a);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  let cameraDistance = sanitizeCameraDistance(options.distance ?? CAMERA_DISTANCE_DEFAULT);
  camera.position.set(0, 13 * cameraDistance, 8.5 * cameraDistance);
  camera.lookAt(0, 0, 0);

  scene.add(new THREE.AmbientLight(0xffffff, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 2.0);
  sun.position.set(6, 12, 4);
  scene.add(sun);
  // A cooler rim light reveals the depth of primitive assemblies without changing
  // their team/element colors or the floor telegraph palette.
  const rim = new THREE.DirectionalLight(0x93c5fd, 0.65);
  rim.position.set(-8, 6, -10);
  scene.add(rim);

  // Crisp, compact labels for combat attribution, casts and ground effects. The
  // overlay is DOM-only presentation; the WebGL scene remains the source of the
  // actual 3D bodies and floor telegraphs.
  const worldLabelRoot = typeof document !== 'undefined' ? document.createElement('div') : undefined;
  if (worldLabelRoot) {
    worldLabelRoot.id = 'world-labels';
    worldLabelRoot.setAttribute('aria-hidden', 'true');
    document.body.appendChild(worldLabelRoot);
  }
  interface WorldLabelElement {
    root: HTMLDivElement;
    primary: HTMLElement;
    detail: HTMLElement;
  }
  const worldLabelElements: WorldLabelElement[] = [];
  const worldLabelProjection = new THREE.Vector3();
  function ensureWorldLabelCapacity(count: number): void {
    if (!worldLabelRoot) return;
    while (worldLabelElements.length < count) {
      const root = document.createElement('div');
      root.className = 'world-label';
      const primary = document.createElement('strong');
      const detail = document.createElement('small');
      root.append(primary, detail);
      worldLabelRoot.append(root);
      worldLabelElements.push({ root, primary, detail });
    }
  }
  function syncWorldLabels(view: ViewState, noFlashing: boolean): void {
    if (!worldLabelRoot) return;
    const descriptors = worldLabelDescriptors(view, noFlashing);
    ensureWorldLabelCapacity(descriptors.length);
    for (const element of worldLabelElements) element.root.hidden = true;
    if (descriptors.length === 0) return;
    camera.updateMatrixWorld();
    const widthLimit = window.innerWidth < 600 ? 170 : 220;
    const reservedRects = ['#player-hud', '#debug-toggle', '#debug-menu', '#msg', '#err', '#hint']
      .map((selector) => document.querySelector(selector)?.getBoundingClientRect())
      .filter((rect): rect is DOMRect => Boolean(rect && rect.width > 0 && rect.height > 0));
    const placed: Array<{ left: number; right: number; top: number; bottom: number }> = [];
    descriptors.forEach((descriptor, index) => {
      const element = worldLabelElements[index];
      if (!element) return;
      worldLabelProjection.set(descriptor.x, descriptor.y, descriptor.z).project(camera);
      if (worldLabelProjection.z < -1 || worldLabelProjection.z > 1
        || Math.abs(worldLabelProjection.x) > 1.15 || Math.abs(worldLabelProjection.y) > 1.15) return;
      const screenX = (worldLabelProjection.x * 0.5 + 0.5) * window.innerWidth;
      const screenY = (-worldLabelProjection.y * 0.5 + 0.5) * window.innerHeight;
      const textWidth = Math.max(descriptor.text.length, descriptor.detail?.length ?? 0);
      const width = Math.min(widthLimit, Math.max(64, textWidth * 6.2 + 14));
      const height = descriptor.detail ? 34 : 22;
      let x = Math.max(width / 2 + 4, Math.min(
        window.innerWidth - width / 2 - 4,
        screenX + (descriptor.offsetXPx ?? 0),
      ));
      let y = Math.max(height + 4, Math.min(window.innerHeight - 8, screenY - descriptor.offsetPx));
      const intersectsReserved = reservedRects.some((rect) => !(
        x + width / 2 < rect.left || x - width / 2 > rect.right
        || y < rect.top || y - height > rect.bottom
      ));
      if (intersectsReserved) return;
      // If two transient labels collide, move the later one upward a small lane.
      // This keeps both the damage attribution and its target readable.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const rect = { left: x - width / 2, right: x + width / 2, top: y - height, bottom: y };
        const collision = placed.some((other) => !(rect.right < other.left || rect.left > other.right
          || rect.bottom < other.top || rect.top > other.bottom));
        if (!collision) {
          placed.push(rect);
          break;
        }
        y = Math.max(height + 4, rect.top - 4);
      }
      element.root.className = `world-label ${descriptor.kind}${descriptor.enemy ? ' enemy' : ''}`;
      element.root.dataset.labelKind = descriptor.kind;
      element.primary.textContent = descriptor.text;
      element.detail.textContent = descriptor.detail ?? '';
      element.detail.hidden = !descriptor.detail;
      element.root.style.color = descriptor.color;
      element.root.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
      element.root.hidden = false;
    });
  }

  // Text sprites are rebuilt only when the visible label set changes, not every frame.
  const labelGroup = new THREE.Group();
  labelGroup.visible = qualityProfile === 'normal';
  scene.add(labelGroup);
  let labelSignature = '';
  function refreshLabels(view: ViewState): void {
    const descriptors = labelDescriptors(view);
    const signature = JSON.stringify(descriptors);
    if (signature === labelSignature) return;
    labelSignature = signature;
    for (const child of [...labelGroup.children]) {
      labelGroup.remove(child);
      const sprite = child as THREE.Sprite;
      const material = sprite.material as THREE.SpriteMaterial;
      material.map?.dispose();
      material.dispose();
    }
    for (const descriptor of descriptors) labelGroup.add(makeLabelSprite(descriptor));
  }

  // Apron: a big dark plane under the arena. It stays below the deepest visual
  // pit so it cannot cover the recessed bottom or liquid surface.
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(800, 800),
    new THREE.MeshBasicMaterial({ color: 0x0e1424 }),
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -20;
  scene.add(apron);

  let floor: THREE.Mesh | null = null;
  let floorSignature = '';
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x161b2c, roughness: 0.95 });
  let grid: THREE.LineSegments | null = null;
  let gridSignature = '';
  const gridMat = new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.32 });

  function terrainSignature(w: number, h: number, pits: PitFootprint[]): string {
    return JSON.stringify({ w, h, pits });
  }

  function ensureGrid(w: number, h: number, pits: PitFootprint[]): void {
    const signature = terrainSignature(w, h, pits);
    if (grid && gridSignature === signature) return;
    if (grid) {
      scene.remove(grid);
      grid.geometry.dispose();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(makeGridVertices(w, h, pits), 3));
    grid = new THREE.LineSegments(geometry, gridMat);
    grid.frustumCulled = false;
    scene.add(grid);
    gridSignature = signature;
  }

  function ensureFloor(w: number, h: number, pits: PitFootprint[]): void {
    ensureGrid(w, h, pits);
    const signature = terrainSignature(w, h, pits);
    if (floor && floorSignature === signature) return;
    if (floor) {
      scene.remove(floor);
      floor.geometry.dispose();
    }
    floor = new THREE.Mesh(makeFloorGeometry(w, h, pits), floorMat);
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    floorSignature = signature;
  }

  // Legacy actors use one InstancedMesh (single draw call). Assembled actors use
  // one InstancedMesh per primitive shape, keeping the same data-driven path without
  // allocating meshes or geometries per part per frame.
  const cubeGeo = new THREE.BoxGeometry(1, 1, 1);
  const cubeMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 });
  let capacity = 16;
  let cubeMesh = new THREE.InstancedMesh(cubeGeo, cubeMat, capacity);
  cubeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // CRITICAL: an InstancedMesh caches its bounding sphere once (computed from the
  // instance matrices on first render). Instance matrices are not part of matrixWorld,
  // so when the camera follows the player far away from that cached sphere, THREE
  // frustum-culls the WHOLE mesh — every actor vanishes. The instance data changes
  // every frame, so culling must stay off.
  cubeMesh.frustumCulled = false;
  scene.add(cubeMesh);

  type PartGeometryKey = EnemyPartShape | EnemyProceduralMesh;
  const partGeometries: Record<PartGeometryKey, THREE.BufferGeometry> = {
    box: new THREE.BoxGeometry(1, 1, 1),
    sphere: new THREE.SphereGeometry(0.5, 16, 12),
    cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
    cone: new THREE.ConeGeometry(0.5, 1, 16),
    capsule: createProceduralMeshGeometry('capsule'),
    faceted: createProceduralMeshGeometry('faceted'),
    wing: createProceduralMeshGeometry('wing'),
    shell: createProceduralMeshGeometry('shell'),
    shard: createProceduralMeshGeometry('shard'),
  };
  interface PartPool { mesh: THREE.InstancedMesh; capacity: number }
  const partPools = new Map<PartGeometryKey, PartPool>();
  // Cues use unlit color so elemental/team readability does not depend on scene lighting.
  const cueMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const cuePools = new Map<PartGeometryKey, PartPool>();
  const partGeometryKeys: readonly PartGeometryKey[] = [
    'box', 'sphere', 'cylinder', 'cone', 'capsule', 'faceted', 'wing', 'shell', 'shard',
  ];
  function emptyPartGeometryCounts(): Record<PartGeometryKey, number> {
    return { box: 0, sphere: 0, cylinder: 0, cone: 0, capsule: 0, faceted: 0, wing: 0, shell: 0, shard: 0 };
  }

  function configureInstancedMesh(mesh: THREE.InstancedMesh): void {
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Instance matrices change every frame and are not in matrixWorld; disabling
    // culling prevents the whole pool from disappearing when the camera moves.
    mesh.frustumCulled = false;
  }

  function ensureCapacity(n: number): void {
    if (n <= capacity) return;
    while (capacity < n) capacity *= 2;
    const next = new THREE.InstancedMesh(cubeGeo, cubeMat, capacity);
    configureInstancedMesh(next);
    scene.remove(cubeMesh);
    cubeMesh.dispose();
    cubeMesh = next;
    scene.add(cubeMesh);
  }

  function ensurePartCapacity(key: PartGeometryKey, n: number): void {
    if (n <= 0) return;
    let pool = partPools.get(key);
    if (!pool) {
      let initialCapacity = 16;
      while (initialCapacity < n) initialCapacity *= 2;
      const mesh = new THREE.InstancedMesh(partGeometries[key], cubeMat, initialCapacity);
      configureInstancedMesh(mesh);
      pool = { mesh, capacity: initialCapacity };
      partPools.set(key, pool);
      scene.add(mesh);
      return;
    }
    if (n <= pool.capacity) return;
    while (pool.capacity < n) pool.capacity *= 2;
    const next = new THREE.InstancedMesh(partGeometries[key], cubeMat, pool.capacity);
    configureInstancedMesh(next);
    scene.remove(pool.mesh);
    pool.mesh.dispose();
    pool.mesh = next;
    scene.add(next);
  }

  function ensureCueCapacity(key: PartGeometryKey, n: number): void {
    if (n <= 0) return;
    let pool = cuePools.get(key);
    if (!pool) {
      let initialCapacity = 16;
      while (initialCapacity < n) initialCapacity *= 2;
      const mesh = new THREE.InstancedMesh(partGeometries[key], cueMaterial, initialCapacity);
      configureInstancedMesh(mesh);
      pool = { mesh, capacity: initialCapacity };
      cuePools.set(key, pool);
      scene.add(mesh);
      return;
    }
    if (n <= pool.capacity) return;
    while (pool.capacity < n) pool.capacity *= 2;
    const next = new THREE.InstancedMesh(partGeometries[key], cueMaterial, pool.capacity);
    configureInstancedMesh(next);
    scene.remove(pool.mesh);
    pool.mesh.dispose();
    pool.mesh = next;
    scene.add(next);
  }

  const tmpMatrix = new THREE.Matrix4();
  const tmpColor = new THREE.Color();
  const tmpPosition = new THREE.Vector3();
  const tmpQuaternion = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const cueRight = new THREE.Vector3();
  const cueUp = new THREE.Vector3();
  const cueProjection = new THREE.Vector3();
  const upAxis = new THREE.Vector3(0, 1, 0);

  // Neutral ground rings make targets readable over both dark floors and colored zones.
  const targetRingGeometry = new THREE.RingGeometry(0.9, 1, 32);
  const targetRings: THREE.Mesh[] = [];
  function ensureTargetRingCapacity(n: number): void {
    while (targetRings.length < n) {
      const material = new THREE.MeshBasicMaterial({
        color: 0xe2e8f0,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(targetRingGeometry, material);
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = 50;
      ring.visible = false;
      scene.add(ring);
      targetRings.push(ring);
    }
  }

  // A small bounded pool shows post-pipeline hit/death attribution without adding
  // gameplay objects or retaining renderer state in the canonical world.
  const combatRings: THREE.Mesh[] = [];
  const combatLines: THREE.Line[] = [];
  function ensureCombatFeedbackCapacity(n: number): void {
    while (combatRings.length < n) {
      const ringMaterial = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0.8, side: THREE.DoubleSide,
        depthTest: false, depthWrite: false,
      });
      const ring = new THREE.Mesh(targetRingGeometry, ringMaterial);
      ring.rotation.x = -Math.PI / 2;
      ring.renderOrder = 60;
      ring.visible = false;
      scene.add(ring);
      combatRings.push(ring);

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
      const lineMaterial = new THREE.LineBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0.5, depthTest: false, depthWrite: false,
      });
      const line = new THREE.Line(geometry, lineMaterial);
      line.renderOrder = 61;
      line.visible = false;
      line.frustumCulled = false;
      scene.add(line);
      combatLines.push(line);
    }
  }

  // Two instanced planes draw every visible HP bar in two draw calls. Sprites and
  // canvas textures would add one draw call and one texture per enemy.
  const actorHpBarGeometry = new THREE.PlaneGeometry(1, 1);
  const actorHpBarBackgroundMaterial = new THREE.MeshBasicMaterial({
    color: 0x020617, transparent: true, opacity: 0.78, depthTest: false, depthWrite: false,
    side: THREE.DoubleSide,
  });
  const actorHpBarFillMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false,
    side: THREE.DoubleSide,
  });
  let actorHpBarCapacity = 16;
  let actorHpBarBackground = new THREE.InstancedMesh(
    actorHpBarGeometry, actorHpBarBackgroundMaterial, actorHpBarCapacity,
  );
  let actorHpBarFill = new THREE.InstancedMesh(
    actorHpBarGeometry, actorHpBarFillMaterial, actorHpBarCapacity,
  );
  for (const mesh of [actorHpBarBackground, actorHpBarFill]) {
    configureInstancedMesh(mesh);
    mesh.renderOrder = mesh === actorHpBarBackground ? 1002 : 1003;
    scene.add(mesh);
  }
  const actorHpBarRight = new THREE.Vector3();
  const actorHpBarModelTop = new THREE.Vector3();
  const actorHpBarProjection = new THREE.Vector3();

  function ensureActorHpBarCapacity(n: number): void {
    if (n <= actorHpBarCapacity) return;
    while (actorHpBarCapacity < n) actorHpBarCapacity *= 2;
    const nextBackground = new THREE.InstancedMesh(
      actorHpBarGeometry, actorHpBarBackgroundMaterial, actorHpBarCapacity,
    );
    const nextFill = new THREE.InstancedMesh(actorHpBarGeometry, actorHpBarFillMaterial, actorHpBarCapacity);
    for (const mesh of [nextBackground, nextFill]) configureInstancedMesh(mesh);
    nextBackground.renderOrder = 1002;
    nextFill.renderOrder = 1003;
    scene.remove(actorHpBarBackground, actorHpBarFill);
    actorHpBarBackground.dispose();
    actorHpBarFill.dispose();
    actorHpBarBackground = nextBackground;
    actorHpBarFill = nextFill;
    scene.add(actorHpBarBackground, actorHpBarFill);
  }

  function syncActorHpBars(view: ViewState): void {
    let count = 0;
    for (const actor of view.actors) {
      if (isActorHpBarViewActor(actor) && actorHpBarRatio(actor) !== undefined) count += 1;
    }
    ensureActorHpBarCapacity(count);
    if (count === 0) {
      actorHpBarBackground.count = 0;
      actorHpBarFill.count = 0;
      return;
    }

    camera.updateMatrixWorld();
    const viewportHeight = Math.max(1, window.innerHeight);
    const pixelsPerWorld = (world: THREE.Vector3): number => {
      const depth = Math.max(0.1, -actorHpBarProjection.copy(world).applyMatrix4(camera.matrixWorldInverse).z);
      return (viewportHeight / 2) / (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * depth);
    };
    const compact = window.innerWidth < 600;
    const barWidthPx = compact ? 36 : 48;
    const barHeightPx = compact ? 3 : 4;
    const barGapPx = compact ? 8 : 10;
    let index = 0;
    for (const actor of view.actors) {
      if (!isActorHpBarViewActor(actor)) continue;
      const ratio = actorHpBarRatio(actor);
      if (ratio === undefined) continue;
      const anchor = actorHpBarAnchor(actor, view.noFlashing === true || view.flashing === 'no-flashing', view.timeMs);
      actorHpBarModelTop.set(anchor.x, anchor.y, anchor.z);
      const ppu = Math.max(1, pixelsPerWorld(actorHpBarModelTop));
      const width = barWidthPx / ppu;
      const height = barHeightPx / ppu;
      const centerY = actorHpBarModelTop.y + (barGapPx + barHeightPx / 2) / ppu;
      tmpPosition.set(anchor.x, centerY, anchor.z);
      tmpScale.set(width, height, 1);
      tmpMatrix.compose(tmpPosition, camera.quaternion, tmpScale);
      actorHpBarBackground.setMatrixAt(index, tmpMatrix);

      actorHpBarRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
      tmpPosition.addScaledVector(actorHpBarRight, -width * (1 - ratio) / 2);
      tmpScale.set(width * ratio, height, 1);
      tmpMatrix.compose(tmpPosition, camera.quaternion, tmpScale);
      actorHpBarFill.setMatrixAt(index, tmpMatrix);
      actorHpBarFill.setColorAt(index, tmpColor.setHex(actorHpBarColor(ratio)));
      index += 1;
    }
    actorHpBarBackground.count = index;
    actorHpBarFill.count = index;
    actorHpBarBackground.instanceMatrix.needsUpdate = true;
    actorHpBarFill.instanceMatrix.needsUpdate = true;
    if (actorHpBarFill.instanceColor) actorHpBarFill.instanceColor.needsUpdate = true;
  }

  // Zone pools
  const circles = Array.from({ length: ZONE_POOL }, (_, i) => {
    const z = makeCircleZone();
    z.fillMesh.position.y = 0.02 + i * 0.004;
    z.ringMesh.position.y = 0.021 + i * 0.004;
    z.line.position.y = 0.026 + i * 0.004;
    z.fillMesh.renderOrder = i;
    z.line.renderOrder = i + 0.5;
    scene.add(z.group);
    return z;
  });
  const shapeGeos = new Map<string, ShapeGeo>();
  function shapeGeoFor(z: ZoneShape): ShapeGeo {
    const key = shapeKey(z);
    let g = shapeGeos.get(key);
    if (!g) {
      // Bounded cache: dynamic fills (e.g. a ring growing every frame) would otherwise
      // grow this map without limit.
      if (shapeGeos.size > 96) {
        for (const old of shapeGeos.values()) {
          old.fill.dispose();
          old.edge.dispose();
        }
        shapeGeos.clear();
      }
      g = buildZoneGeometry(z);
      shapeGeos.set(key, g);
    }
    return g;
  }
  const rects = Array.from({ length: RECT_POOL }, (_, i) => {
    const z = makeShapeZone();
    z.group.position.y = 0.016 + i * 0.002;
    scene.add(z.group);
    return z;
  });

  // Recessed terrain pits are presentation-only meshes driven by ViewZone data.
  // They never create collision, liquid damage or respawn state.
  const pitVisuals: PitVisual[] = [];
  function syncPitVisuals(presentations: PitPresentation[], timeMs: number, noFlashing = false): void {
    for (let i = 0; i < presentations.length; i++) {
      const presentation = presentations[i];
      const key = pitPresentationKey(presentation);
      let visual = pitVisuals[i];
      if (!visual || visual.key !== key) {
        if (visual) {
          scene.remove(visual.group);
          disposePitVisual(visual);
        }
        visual = createPitVisual(presentation);
        pitVisuals[i] = visual;
        scene.add(visual.group);
      }
      updatePitVisual(visual, presentation, timeMs, noFlashing);
    }
    for (let i = presentations.length; i < pitVisuals.length; i++) {
      const visual = pitVisuals[i];
      scene.remove(visual.group);
      disposePitVisual(visual);
    }
    pitVisuals.length = presentations.length;
  }

  // Chunk terrain: one merged heightfield mesh plus one transparent liquid mesh.
  // Geometry is rebuilt only when a visible cell's canonical state changes.
  const terrainSolidMesh = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  );
  terrainSolidMesh.frustumCulled = false;
  scene.add(terrainSolidMesh);
  const terrainLiquidMesh = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  terrainLiquidMesh.frustumCulled = false;
  terrainLiquidMesh.renderOrder = 3;
  scene.add(terrainLiquidMesh);
  let previousTerrainCells: ViewTerrainCell[] = [];

  function terrainChanged(cells: ViewTerrainCell[]): boolean {
    let changed = cells.length !== previousTerrainCells.length;
    for (let i = 0; i < cells.length && !changed; i++) {
      const previous = previousTerrainCells[i];
      const cell = cells[i];
      const previousLiquid = previous?.liquid;
      const liquid = cell.liquid;
      changed = !previous
        || previous.id !== cell.id
        || previous.chunkId !== cell.chunkId
        || previous.minX !== cell.minX || previous.minY !== cell.minY
        || previous.maxX !== cell.maxX || previous.maxY !== cell.maxY
        || previous.elevation !== cell.elevation
        || previous.kind !== cell.kind
        || previous.pitDepth !== cell.pitDepth
        || previousLiquid?.kind !== liquid?.kind
        || previousLiquid?.depth !== liquid?.depth
        || previousLiquid?.surfaceElevation !== liquid?.surfaceElevation;
    }
    previousTerrainCells = cells;
    return changed;
  }

  function syncChunkTerrain(cells: ViewTerrainCell[]): void {
    if (terrainChanged(cells)) {
      const geometries = buildTerrainGeometries(cells);
      terrainSolidMesh.geometry.dispose();
      terrainSolidMesh.geometry = geometries.solid;
      terrainLiquidMesh.geometry.dispose();
      terrainLiquidMesh.geometry = geometries.liquid;
    }
    terrainSolidMesh.visible = true;
    terrainLiquidMesh.visible = true;
  }

  // Walls: one InstancedMesh (blocks), rebuilt each frame when the count changes.
  const wallGeo = new THREE.BoxGeometry(1, 1, 1);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x3b4661, roughness: 0.9 });
  let wallCap = 8;
  let wallMesh = new THREE.InstancedMesh(wallGeo, wallMat, wallCap);
  wallMesh.frustumCulled = false;
  wallMesh.count = 0;
  scene.add(wallMesh);
  const wallHeight = 1.4;

  function ensureWallCapacity(n: number): void {
    if (n <= wallCap) return;
    while (wallCap < n) wallCap *= 2;
    const next = new THREE.InstancedMesh(wallGeo, wallMat, wallCap);
    next.frustumCulled = false;
    next.count = 0;
    scene.remove(wallMesh);
    wallMesh.dispose();
    wallMesh = next;
    scene.add(wallMesh);
  }

  // Projectiles share one dynamic InstancedMesh: no mesh allocation per shot/frame.
  const projectileGeo = new THREE.SphereGeometry(0.5, 12, 8);
  const projectileMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  let projectileCap = 16;
  let projectileMesh = new THREE.InstancedMesh(projectileGeo, projectileMat, projectileCap);
  configureInstancedMesh(projectileMesh);
  projectileMesh.count = 0;
  scene.add(projectileMesh);

  function ensureProjectileCapacity(n: number): void {
    if (n <= projectileCap) return;
    while (projectileCap < n) projectileCap *= 2;
    const next = new THREE.InstancedMesh(projectileGeo, projectileMat, projectileCap);
    configureInstancedMesh(next);
    next.count = 0;
    scene.remove(projectileMesh);
    projectileMesh.dispose();
    projectileMesh = next;
    scene.add(projectileMesh);
  }

  let fittedArena = { w: 18, h: 12 };
  let follow: { x: number; y: number } | null = null;
  /** Requested whole-scene/court framing; portrait uses the follow fallback below. */
  let fitRect: { x: number; y: number; w: number; h: number } | null = null;
  let fitRectBossFallback = false;

  // Arenas up to ~24x16 fit the screen entirely (home view). Larger arenas (e.g. the
  // 100x100 field) switch to a follow-camera at a fixed readable height; an active
  // boss fight requests the whole-court fit on landscape instead.
  const FIT_LIMIT_W = 24;
  const FIT_LIMIT_H = 16;

  function viewportAspect(): number {
    const aspect = camera.aspect;
    return Number.isFinite(aspect) && aspect > 0 ? Math.max(0.1, aspect) : 1;
  }

  function fitCamera(): void {
    const aspect = viewportAspect();
    const portrait = aspect < 1;
    // Portrait fitting can require a very large distance. Cap the compensation so
    // follow mode stays readable and cannot run away on extremely narrow screens;
    // landscape overview/court fits retain the original calculation.
    const portraitOut = fitRectBossFallback && portrait
      ? Math.min(4.25, Math.max(3.5, 1.25 / aspect))
      : Math.min(fitRect ? 2.25 : 1.8, Math.max(1, 1.25 / aspect));
    let focusX = 0;
    let focusY = 0;
    let fitScale = 1.15 * portraitOut;
    // Close user zoom is a player-follow view, not a crop around the scene centre.
    // At/above the default, retain the existing whole-scene/court framing.
    if (follow && cameraDistance < CAMERA_DISTANCE_DEFAULT) {
      focusX = follow.x;
      focusY = follow.y;
    } else if (fitRect && !portrait) {
      // Fit a specific rectangle (the boss court during a fight) as the baseline.
      // The user distance then scales this baseline instead of replacing it.
      const rectScale = Math.max(1, fitRect.w / 18, fitRect.h / 12);
      fitScale = rectScale * portraitOut;
      focusX = fitRect.x;
      focusY = fitRect.y;
    } else if (!fitRect && !portrait && fittedArena.w <= FIT_LIMIT_W && fittedArena.h <= FIT_LIMIT_H) {
      const arenaScale = Math.max(1, fittedArena.w / 18, fittedArena.h / 12);
      fitScale = arenaScale * portraitOut;
    } else {
      // A wide scene/court cannot be fitted to a narrow portrait screen without
      // making the player tiny. Follow the player instead, with a bounded zoom.
      // This also avoids the unbounded camera distance (and far-plane clipping)
      // caused by multiplying every portrait fit by 1/aspect.
      focusX = follow ? follow.x : fitRect?.x ?? 0;
      focusY = follow ? follow.y : fitRect?.y ?? 0;
    }
    const offset = cameraOffset(fitScale, cameraDistance);
    camera.position.set(focusX, offset.height, focusY + offset.back);
    // Aim slightly above the floor so vertical body parts and wall depth remain
    // visible instead of collapsing into a top-down diagram.
    camera.lookAt(focusX, 1.8, focusY);
    // The high end of the user range must not clip against the old far plane.
    camera.far = Math.max(200, camera.position.length() * 2 + 100);
    camera.updateProjectionMatrix();
  }

  function setCameraDistance(distance: number): void {
    cameraDistance = sanitizeCameraDistance(distance);
    fitCamera();
  }

  function getCameraDistance(): number {
    return cameraDistance;
  }

  function getCameraPosition(): { x: number; y: number; z: number } {
    return { x: camera.position.x, y: camera.position.y, z: camera.position.z };
  }

  function resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w > 0 && h > 0 ? w / h : 1;
    fitCamera();
  }

  function setQualityProfile(profile: RendererQualityProfile): void {
    qualityProfile = profile;
    renderer.setPixelRatio(profile === 'low' ? 1 : maxPixelRatio);
    labelGroup.visible = profile === 'normal';
    if (profile === 'low') {
      for (const ring of targetRings) ring.visible = false;
    }
    resize();
  }

  function getQualityProfile(): RendererQualityProfile {
    return qualityProfile;
  }

  function drawCombatFeedback(view: ViewState, noFlashing: boolean): void {
    const entries = feedbackEntries(view);
    ensureCombatFeedbackCapacity(entries.length);
    for (const ring of combatRings) ring.visible = false;
    for (const line of combatLines) line.visible = false;
    entries.forEach((feedback, index) => {
      const progress = Math.max(0, Math.min(1, feedback.progress));
      const ring = combatRings[index];
      const radius = noFlashing
        ? feedback.lethal ? 1.15 : 0.65
        : feedback.lethal ? 0.55 + progress * 1.5 : 0.35 + progress * 0.8;
      ring.visible = true;
      ring.position.set(feedback.x, (feedback.z ?? 0) + 0.18, feedback.y);
      ring.scale.set(radius, radius, 1);
      const ringMaterial = ring.material as THREE.MeshBasicMaterial;
      ringMaterial.color.setHex(feedback.color);
      ringMaterial.opacity = noFlashing ? 0.65 : Math.max(0, (1 - progress) * (feedback.lethal ? 0.95 : 0.7));

      if (feedback.sourceX === undefined || feedback.sourceY === undefined) return;
      const line = combatLines[index];
      const positions = line.geometry.getAttribute('position') as THREE.BufferAttribute;
      positions.setXYZ(0, feedback.sourceX, (feedback.sourceZ ?? 0) + 0.22, feedback.sourceY);
      positions.setXYZ(1, feedback.x, (feedback.z ?? 0) + 0.22, feedback.y);
      positions.needsUpdate = true;
      line.visible = true;
      const lineMaterial = line.material as THREE.LineBasicMaterial;
      lineMaterial.color.setHex(feedback.color);
      lineMaterial.opacity = noFlashing ? 0.55 : Math.max(0, (1 - progress) * (feedback.lethal ? 0.8 : 0.35));
    });
  }

  function render(view: ViewState): void {
    const noFlashing = isViewNoFlashing(view);
    const activeHits = new Map<string, number>();
    if (!noFlashing) {
      for (const feedback of view.combatFeedback ?? []) {
        if (feedback.progress < 0.38) activeHits.set(feedback.targetId, feedback.color);
      }
    }
    const chunkTerrain = view.terrain !== undefined;
    const terrainPits = chunkTerrain ? [] : pitPresentations(view.zones);
    apron.visible = !chunkTerrain;
    if (chunkTerrain) {
      syncChunkTerrain(view.terrain!);
      if (floor) floor.visible = false;
      if (grid) grid.visible = false;
    } else {
      ensureFloor(view.arena.w, view.arena.h, terrainPits.map((pit) => pit.footprint));
      if (floor) floor.visible = true;
      if (grid) grid.visible = true;
      terrainSolidMesh.visible = false;
      terrainLiquidMesh.visible = false;
    }
    const bigMap = view.arena.w > FIT_LIMIT_W || view.arena.h > FIT_LIMIT_H;
    const portrait = viewportAspect() < 1;
    const followsPlayer = bigMap || portrait || cameraDistance < CAMERA_DISTANCE_DEFAULT;
    const bossActor = view.actors.find((actor) => actor.alive && (actor.kind === 'boss' || actor.kind === 'elite'));
    // A dormant court does not request focusRect yet, but its boss must not disappear
    // behind a player-only follow camera. Derive a bounded presentation rectangle
    // from the two live actors; armed fights continue to use the authored court rect.
    const bossRect = !view.focusRect && bossActor
      ? {
          x: (view.focus.x + bossActor.x) / 2,
          y: (view.focus.y + bossActor.y) / 2,
          w: Math.min(38, Math.max(16, Math.abs(view.focus.x - bossActor.x) + 8)),
          h: Math.min(28, Math.max(12, Math.abs(view.focus.y - bossActor.y) + 8)),
        }
      : null;
    const fr = view.focusRect ?? bossRect;
    const portraitBoss = portrait && fr ? bossActor : undefined;
    const followTarget = portraitBoss
      ? { x: (view.focus.x + portraitBoss.x) / 2, y: (view.focus.y + portraitBoss.y) / 2 }
      : view.focus;
    const rectChanged =
      (fr?.x ?? null) !== (fitRect?.x ?? null) ||
      (fr?.y ?? null) !== (fitRect?.y ?? null) ||
      (fr?.w ?? null) !== (fitRect?.w ?? null) ||
      (fr?.h ?? null) !== (fitRect?.h ?? null);
    if (
      fittedArena.w !== view.arena.w ||
      fittedArena.h !== view.arena.h ||
      rectChanged ||
      (followsPlayer && (!follow || follow.x !== followTarget.x || follow.y !== followTarget.y))
    ) {
      fittedArena = { w: view.arena.w, h: view.arena.h };
      fitRect = fr ? { ...fr } : null;
      fitRectBossFallback = Boolean(bossRect && !view.focusRect);
      follow = followsPlayer ? { ...followTarget } : null;
      fitCamera();
    }

    // ---- Actors ----
    const partCounts = emptyPartGeometryCounts();
    const cueCounts = emptyPartGeometryCounts();
    const cueActors = [...view.actors, ...(view.groundMarkers ?? [])];
    for (const actor of cueActors) {
      if (!actor.alive && actor.kind !== 'player') continue;
      if (!actor.groundZone) {
        for (const part of viewActorModelParts(actor) ?? []) partCounts[part.proceduralMesh ?? part.shape]++;
      }
      for (const cue of abilityCuesForActor(actor, noFlashing ? 0 : view.timeMs)) cueCounts[cue.shape]++;
    }
    for (const key of partGeometryKeys) {
      ensurePartCapacity(key, partCounts[key]);
      ensureCueCapacity(key, cueCounts[key]);
    }
    ensureCapacity(Math.max(1, view.actors.length));
    const partIndices = emptyPartGeometryCounts();
    const cueIndices = emptyPartGeometryCounts();
    let i = 0;
    for (const a of view.actors) {
      // Dead enemies are simulation history, not permanent map clutter. Keep a dead
      // player visible behind the death overlay, but do not draw gray enemy corpses.
      if (!a.alive && a.kind !== 'player') continue;
      if (a.groundZone) continue;
      const pulse = a.alive && !noFlashing ? Math.max(0, Math.min(1, a.pulse ?? 0)) : 0;
      const planarScale = a.alive ? 1 + pulse * 0.18 : 0.5;
      const verticalScale = a.alive ? 1 + pulse * 0.18 : 0.12;
      const modelParts = viewActorModelParts(a);
      if (modelParts) {
        for (const part of modelParts) {
          const geometryKey = part.proceduralMesh ?? part.shape;
          const index = partIndices[geometryKey]++;
          tmpPosition.set(
            a.x + part.offset.x * planarScale,
            (a.z ?? 0) + part.offset.z * verticalScale,
            a.y + part.offset.y * planarScale,
          );
          tmpQuaternion.setFromAxisAngle(upAxis, -((part.rotationYDeg ?? 0) * Math.PI) / 180);
          tmpScale.set(part.size.x * planarScale, part.size.z * verticalScale, part.size.y * planarScale);
          tmpMatrix.compose(tmpPosition, tmpQuaternion, tmpScale);
          const mesh = partPools.get(geometryKey)!.mesh;
          mesh.setMatrixAt(index, tmpMatrix);
          mesh.setColorAt(index, tmpColor.setHex(activeHits.get(a.id) ?? (a.alive ? part.color : 0x475569)));
        }
        continue;
      }
      const isBoss = a.kind === 'boss';
      const baseHeight = isBoss ? 1.6 : a.kind === 'elite' ? 1.2
        : a.kind === 'player' ? 0.8 + (noFlashing ? 0 : Math.sin(view.timeMs / 180) * 0.06) : 0.7;
      const height = a.alive ? baseHeight * (1 + pulse * 0.18) : 0.08;
      const cast = a.patternCast ?? a.cast;
      const whole = a.alive && (a.motion || cast)
        ? enemyWholeActorMotion(a.motion, cast, view.timeMs, noFlashing, enemyAnimationPhase(a.id))
        : undefined;
      const motionScaleX = whole?.scale.x ?? 1;
      const motionScaleY = whole?.scale.y ?? 1;
      const motionScaleZ = whole?.scale.z ?? 1;
      tmpPosition.set(
        a.x + (whole?.offset.x ?? 0),
        (a.z ?? 0) + height / 2 * motionScaleZ + (whole?.offset.z ?? 0),
        a.y + (whole?.offset.y ?? 0),
      );
      tmpQuaternion.setFromAxisAngle(upAxis, -((whole?.rotationYDeg ?? 0) * Math.PI) / 180);
      tmpScale.set(a.half * 2 * planarScale * motionScaleX, height * motionScaleZ, a.half * 2 * planarScale * motionScaleY);
      tmpMatrix.compose(tmpPosition, tmpQuaternion, tmpScale);
      cubeMesh.setMatrixAt(i, tmpMatrix);
      cubeMesh.setColorAt(i, tmpColor.setHex(activeHits.get(a.id) ?? (a.alive ? a.color : 0x475569)));
      i++;
    }

    // Ability sigils use separate unlit pools and screen-aligned placement. The view
    // contains the full kit; the compact renderer rotates non-active cues for bosses.
    cueRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    cueUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    camera.updateMatrixWorld();
    const compactCues = window.innerWidth < 600;
    const cueSizePx = compactCues ? 22 : 28;
    const cueGapPx = compactCues ? 18 : 22;
    for (const a of cueActors) {
      if (!a.alive && a.kind !== 'player') continue;
      const cues = abilityCuesForActor(a, noFlashing ? 0 : view.timeMs);
      const anchor = actorHpBarAnchor(a, noFlashing, view.timeMs);
      tmpPosition.set(anchor.x, anchor.y, anchor.z);
      const cueDepth = Math.max(0.1, -cueProjection.copy(tmpPosition).applyMatrix4(camera.matrixWorldInverse).z);
      const cuePixelsPerWorld = (window.innerHeight / 2)
        / (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * cueDepth);
      const size = Math.max(0.08, cueSizePx / cuePixelsPerWorld);
      for (let cueIndex = 0; cueIndex < cues.length; cueIndex += 1) {
        const cue = cues[cueIndex];
        const geometryKey = cue.shape;
        const index = cueIndices[geometryKey]++;
        const active = cueIndex === 0 && (a.cast || a.patternCast);
        const castPulse = active && !noFlashing ? 1 + Math.sin((a.patternCast ?? a.cast)!.progress * Math.PI) * 0.22 : 1;
        const bobPx = noFlashing ? 0 : Math.sin(view.timeMs / 300 + enemyAnimationPhase(a.id) + cueIndex) * 2;
        tmpPosition.set(anchor.x, anchor.y, anchor.z);
        tmpPosition.addScaledVector(cueRight, (cueIndex - (cues.length - 1) / 2) * size * 1.35);
        tmpPosition.addScaledVector(cueUp, (cueGapPx + cueSizePx / 2 + bobPx) / cuePixelsPerWorld);
        tmpQuaternion.copy(camera.quaternion);
        tmpScale.set(size * castPulse, size * castPulse, size * castPulse);
        tmpMatrix.compose(tmpPosition, tmpQuaternion, tmpScale);
        const mesh = cuePools.get(geometryKey)!.mesh;
        mesh.setMatrixAt(index, tmpMatrix);
        mesh.setColorAt(index, tmpColor.setHex(cue.color));
      }
    }
    cubeMesh.count = i;
    cubeMesh.instanceMatrix.needsUpdate = true;
    if (cubeMesh.instanceColor) cubeMesh.instanceColor.needsUpdate = true;
    for (const key of partGeometryKeys) {
      const pool = partPools.get(key);
      if (!pool) continue;
      pool.mesh.count = partIndices[key];
      pool.mesh.instanceMatrix.needsUpdate = true;
      if (pool.mesh.instanceColor) pool.mesh.instanceColor.needsUpdate = true;
    }
    for (const key of partGeometryKeys) {
      const pool = cuePools.get(key);
      if (!pool) continue;
      pool.mesh.count = cueIndices[key];
      pool.mesh.instanceMatrix.needsUpdate = true;
      if (pool.mesh.instanceColor) pool.mesh.instanceColor.needsUpdate = true;
    }

    // ---- Target rings (presentation only; hazards and deployables are excluded) ----
    ensureTargetRingCapacity(qualityProfile === 'normal' ? Math.max(1, view.actors.length) : 1);
    let ringIndex = 0;
    for (const actor of view.actors) {
      const feedback = actor.alive ? actor.heroFeedback : undefined;
      if (qualityProfile !== 'normal' || (!isTargetViewActor(actor) && !feedback)) continue;
      const ring = targetRings[ringIndex++];
      const baseRadius = Math.max(0.65, actor.half * 1.8 + 0.25);
      const cast = actor.patternCast ?? actor.cast;
      const castCue = cast
        ? abilityCuesForActor(actor, noFlashing ? 0 : view.timeMs).find((cue) => cue.id === actor.activeCueId)
          ?? abilityCuesForActor(actor, noFlashing ? 0 : view.timeMs)[0]
        : undefined;
      const radius = (feedback && !noFlashing ? baseRadius * (1 + feedback.progress * 0.45) : baseRadius)
        * (cast ? 1 + cast.progress * 0.16 : 1);
      ring.visible = true;
      ring.position.set(actor.x, (actor.z ?? 0) + 0.07, actor.y);
      ring.scale.set(radius, radius, 1);
      const material = ring.material as THREE.MeshBasicMaterial;
      material.color.setHex(feedback?.color ?? castCue?.color ?? (actor.kind === 'boss' ? 0xf0abfc : actor.kind === 'elite' ? 0xfbbf24 : 0xe2e8f0));
      material.opacity = feedback
        ? noFlashing ? 0.55 : (1 - feedback.progress) * 0.8
        : cast ? 0.9 : actor.kind === 'boss' || actor.kind === 'elite' ? 0.7 : 0.5;
    }
    for (; ringIndex < targetRings.length; ringIndex++) targetRings[ringIndex].visible = false;

    // ---- Walls (blocking rects → tall dark blocks) ----
    ensureWallCapacity(Math.max(1, view.walls.length));
    let wi = 0;
    for (const w of view.walls) {
      const cw = w.maxX - w.minX;
      const ch = w.maxY - w.minY;
      tmpMatrix.makeScale(cw, wallHeight, ch);
      tmpMatrix.setPosition((w.minX + w.maxX) / 2, wallHeight / 2, (w.minY + w.maxY) / 2);
      wallMesh.setMatrixAt(wi++, tmpMatrix);
    }
    wallMesh.count = wi;
    wallMesh.instanceMatrix.needsUpdate = true;

    // ---- Projectiles: one draw call, dynamic instance matrices/colors ----
    const projectiles = view.projectiles ?? [];
    ensureProjectileCapacity(Math.max(1, projectiles.length));
    let projectileIndex = 0;
    for (const projectile of projectiles) {
      const diameter = Math.max(0.12, projectile.radius * 2);
      tmpMatrix.makeScale(diameter, diameter, diameter);
      tmpMatrix.setPosition(projectile.x, Math.max(0.18, projectile.radius), projectile.y);
      projectileMesh.setMatrixAt(projectileIndex, tmpMatrix);
      projectileMesh.setColorAt(projectileIndex, tmpColor.setHex(projectile.color));
      projectileIndex += 1;
    }
    projectileMesh.count = projectileIndex;
    projectileMesh.instanceMatrix.needsUpdate = true;
    if (projectileMesh.instanceColor) projectileMesh.instanceColor.needsUpdate = true;

    // ---- Zones: circles first (danger / safe), then other shapes (cones/rings/lines/rects) ----
    const dedicatedPits = new Set<ViewZone>(chunkTerrain
      ? view.zones.filter((zone) => zone.color === 'pit')
      : terrainPits.map((pit) => pit.zone));
    let ci = 0;
    let ri = 0;
    for (const z of view.zones) {
      if (dedicatedPits.has(z)) continue;
      if (z.shape.shape === 'circle') {
        if (ci >= circles.length) continue;
        const cz = circles[ci++];
        const col = zoneColor(z.color);
        const isPit = z.color === 'pit';
        cz.group.visible = true;
        cz.group.renderOrder = zoneOrder(z.color, z.outline);
        // Safe zones sit visually above danger fills so both colours read at once.
        // Pits use a slightly raised dark floor layer so the arena plane cannot hide
        // the inset. The inner layer is presentation only; physical pit, liquid and
        // respawn rules live in the explicit MapRuntime, not in this renderer.
        const zoneY = (z.elevation ?? 0) + (isPit ? 0.024 : z.color === 'safe' ? 0.05 : z.color === 'danger' ? 0.03 : 0);
        cz.group.position.set(z.offset?.x ?? 0, zoneY, z.offset?.y ?? 0);
        const r = z.radius > 0 ? z.radius : z.shape.radius;
        cz.group.scale.set(r, 1, r);
        (cz.fillMesh.material as THREE.MeshBasicMaterial).color.setHex(col);
        (cz.fillMesh.material as THREE.MeshBasicMaterial).opacity = z.opacity;
        (cz.line.material as THREE.LineBasicMaterial).color.setHex(isPit ? 0x475569 : col);
        (cz.line.material as THREE.LineBasicMaterial).opacity = isPit ? 0.8 : 0.9;
        cz.line.visible = z.outline !== false;
        cz.ringMesh.visible = z.outline !== false;
        cz.innerMesh.visible = isPit;
        if (isPit) {
          const inset = Math.max(0.58, 1 - (z.depth ?? 0.65) * 0.18);
          cz.innerMesh.scale.set(inset, inset, 1);
          cz.innerMat.color.setHex(0x000000);
          cz.innerMat.opacity = 0.98;
        }
      } else {
        if (ri >= rects.length) continue;
        const rz = rects[ri++];
        const col = zoneColor(z.color);
        const isPit = z.color === 'pit';
        const key = shapeKey(z.shape);
        if (rz.key !== key) {
          const g = shapeGeoFor(z.shape);
          rz.fill.geometry = g.fill;
          rz.innerFill.geometry = g.fill;
          rz.edge.geometry = g.edge;
          rz.key = key;
        }
        rz.group.visible = true;
        rz.group.renderOrder = zoneOrder(z.color, z.outline);
        const zoneY = (z.elevation ?? 0) + (isPit ? 0.024 : z.color === 'safe' ? 0.05 : z.color === 'danger' ? (z.outline === false ? 0.03 : 0.011) : 0.016);
        rz.group.position.set(z.offset?.x ?? 0, zoneY, z.offset?.y ?? 0);
        rz.group.rotation.y = -((z.shape.rotationDeg ?? 0) * Math.PI) / 180;
        // Telegraph growth: non-circle shapes expand from their anchor point. The
        // view has already scaled the zone's local offset, so we scale the geometry
        // around its own origin only for shapes anchored at the origin (cones, caps).
        const scl = z.scale ?? 1;
        rz.group.scale.set(scl, 1, scl);
        rz.fillMat.color.setHex(col);
        rz.fillMat.opacity = z.opacity;
        rz.edgeMat.color.setHex(isPit ? 0x475569 : col);
        rz.edge.visible = z.outline !== false;
        rz.innerFill.visible = isPit;
        if (isPit) {
          const inset = Math.max(0.58, 1 - (z.depth ?? 0.65) * 0.18);
          // Custom zone geometry lives in XZ (unlike CircleGeometry's XY plane).
          rz.innerFill.scale.set(inset, 1, inset);
          rz.innerFillMat.color.setHex(0x000000);
          rz.innerFillMat.opacity = 0.98;
        }
      }
    }
    syncPitVisuals(terrainPits, view.timeMs, noFlashing);
    for (; ci < circles.length; ci++) circles[ci].group.visible = false;
    for (; ri < rects.length; ri++) rects[ri].group.visible = false;
    drawCombatFeedback(view, noFlashing);

    if (qualityProfile === 'normal') {
      labelGroup.visible = true;
      refreshLabels(view);
    } else {
      labelGroup.visible = false;
    }
    syncActorHpBars(view);
    syncWorldLabels(view, noFlashing);
    renderer.render(scene, camera);
  }

  return {
    resize,
    render,
    setCameraDistance,
    getCameraDistance,
    getCameraPosition,
    setQualityProfile,
    getQualityProfile,
    dispose(): void {
      worldLabelRoot?.remove();
      worldLabelElements.length = 0;
      for (const child of [...labelGroup.children]) {
        const sprite = child as THREE.Sprite;
        const material = sprite.material as THREE.SpriteMaterial;
        material.map?.dispose();
        material.dispose();
      }
      labelGroup.clear();
      for (const visual of pitVisuals) {
        scene.remove(visual.group);
        disposePitVisual(visual);
      }
      pitVisuals.length = 0;
      for (const g of shapeGeos.values()) {
        g.fill.dispose();
        g.edge.dispose();
      }
      shapeGeos.clear();
      scene.remove(actorHpBarBackground, actorHpBarFill);
      actorHpBarBackground.dispose();
      actorHpBarFill.dispose();
      actorHpBarGeometry.dispose();
      actorHpBarBackgroundMaterial.dispose();
      actorHpBarFillMaterial.dispose();
      if (grid) grid.geometry.dispose();
      gridMat.dispose();
      if (floor) floor.geometry.dispose();
      floorMat.dispose();
      targetRingGeometry.dispose();
      for (const ring of targetRings) (ring.material as THREE.Material).dispose();
      targetRings.length = 0;
      for (const ring of combatRings) {
        scene.remove(ring);
        (ring.material as THREE.Material).dispose();
      }
      combatRings.length = 0;
      for (const line of combatLines) {
        scene.remove(line);
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
      }
      combatLines.length = 0;
      apron.geometry.dispose();
      (apron.material as THREE.Material).dispose();
      wallGeo.dispose();
      wallMat.dispose();
      projectileMesh.dispose();
      projectileGeo.dispose();
      projectileMat.dispose();
      cubeGeo.dispose();
      for (const pool of partPools.values()) pool.mesh.dispose();
      partPools.clear();
      for (const pool of cuePools.values()) pool.mesh.dispose();
      cuePools.clear();
      cueMaterial.dispose();
      for (const geometry of Object.values(partGeometries)) geometry.dispose();
      cubeMat.dispose();
      renderer.dispose();
    },
  };
}
