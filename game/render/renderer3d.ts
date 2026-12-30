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
import type { EnemyPartShape } from '../../engine/core/assembly.js';
import { layoutScreenPlates } from '../actor-label.js';
import type { ScreenRect } from '../actor-label.js';
import { isStatusPlateViewActor, isTargetViewActor } from '../view-state.js';
import type { ViewActor, ViewLabel, ViewState, ViewZone } from '../view-state.js';

const COLOR_DANGER = 0xef4444;
const COLOR_SAFE = 0x22c55e;
const COLOR_SLOW = 0x38bdf8;
const COLOR_BURN = 0xf97316;
const COLOR_IDEAS = 0x64748b;
const COLOR_PORTAL = 0xa78bfa;

/** Draw priority: static fields < danger footprint < danger fill < safe zones. */
function zoneOrder(kind: string, outline: boolean | undefined): number {
  if (kind === 'link') return 40;
  if (kind === 'portal') return 35;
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
  const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 });
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
  group.add(fillMesh, ringMesh, line);
  group.visible = false;
  return { group, fillMesh, ringMesh, line };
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
  const group = new THREE.Group();
  const fill = new THREE.Mesh(new THREE.BufferGeometry(), fillMat);
  const edge = new THREE.LineSegments(new THREE.BufferGeometry(), edgeMat);
  group.add(fill, edge);
  group.visible = false;
  return { group, fillMat, edgeMat, fill, edge, key: '' };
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
function labelDescriptors(view: ViewState): LabelDescriptor[] {
  const labels: LabelDescriptor[] = view.zones.flatMap((zone) => {
    if (!zone.label) return [];
    const offset = zone.offset ?? { x: 0, y: 0 };
    return [{
      text: zone.label,
      x: offset.x,
      y: offset.y - zoneLabelRadius(zone) - 0.8,
      color: zoneCssColor(zone),
      size: 0.75,
    }];
  });
  for (const label of view.labels ?? []) labels.push(labelDescriptor(label));
  return labels;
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

interface ActorStatusSprite {
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  signature: string;
}

function createActorStatusSprite(): ActorStatusSprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas2D context unavailable for actor status plates');
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.renderOrder = 1001;
  sprite.frustumCulled = false;
  return { sprite, canvas, context, texture, signature: '' };
}

function actorStatusTop(actor: ViewActor): number {
  if (actor.parts && actor.parts.length > 0) {
    return Math.max(...actor.parts.map((part) => part.offset.z + part.size.z / 2));
  }
  return actor.kind === 'boss' ? 1.6 : actor.kind === 'player' ? 0.8 : 0.7;
}

function drawActorStatusSprite(status: ActorStatusSprite, actor: ViewActor): void {
  const { context, canvas } = status;
  const name = actor.name ?? actor.id;
  const hp = Math.max(0, actor.hp ?? 0);
  const maxHp = actor.maxHp ?? 1;
  const ratio = Math.max(0, Math.min(1, hp / maxHp));
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = 'rgba(2, 6, 23, 0.88)';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = 'rgba(148, 163, 184, 0.55)';
  context.lineWidth = 2;
  context.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);
  context.font = '700 32px system-ui, sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineWidth = 5;
  context.strokeStyle = 'rgba(2, 6, 23, 0.95)';
  context.strokeText(name, canvas.width / 2, 23, canvas.width - 32);
  context.fillStyle = actor.kind === 'boss' ? '#f0abfc' : '#e2e8f0';
  context.fillText(name, canvas.width / 2, 23, canvas.width - 32);
  context.fillStyle = 'rgba(15, 23, 42, 0.94)';
  context.fillRect(20, 45, 216, 20);
  context.fillStyle = ratio <= 0.3 ? '#ef4444' : ratio <= 0.6 ? '#f59e0b' : '#22c55e';
  context.fillRect(22, 47, 212 * ratio, 16);
  context.strokeStyle = 'rgba(226, 232, 240, 0.55)';
  context.lineWidth = 2;
  context.strokeRect(20, 45, 216, 20);
  context.font = '600 18px system-ui, sans-serif';
  context.fillStyle = '#cbd5e1';
  context.fillText(`${Math.ceil(hp)} / ${maxHp}`, canvas.width / 2, 82);
}

export interface Renderer3D {
  resize(): void;
  render(view: ViewState): void;
  dispose(): void;
}

const ZONE_POOL = 12; // max simultaneous circles
const RECT_POOL = 16; // max simultaneous non-circle shapes (static zones + danger + fills)

export function createRenderer3D(canvas: HTMLCanvasElement): Renderer3D {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0f1a);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  camera.position.set(0, 13, 8.5);
  camera.lookAt(0, 0, 0);

  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(6, 12, 4);
  scene.add(sun);

  // Text sprites are rebuilt only when the visible label set changes, not every frame.
  const labelGroup = new THREE.Group();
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

  // Apron: a big dark plane under the arena. The follow-camera on large maps can look
  // past the arena edge — an apron keeps the horizon consistent instead of raw void.
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(800, 800),
    new THREE.MeshBasicMaterial({ color: 0x0e1424 }),
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -0.02;
  scene.add(apron);

  let floor: THREE.Mesh | null = null;
  let floorSize = { w: 18, h: 12 };
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x161b2c, roughness: 0.95 });
  let grid: THREE.LineSegments | null = null;
  let gridSize = { w: 0, h: 0 };
  const gridMat = new THREE.LineBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.32 });

  function ensureGrid(w: number, h: number): void {
    if (grid && gridSize.w === w && gridSize.h === h) return;
    if (grid) {
      scene.remove(grid);
      grid.geometry.dispose();
    }
    const vertices: number[] = [];
    const spacing = 4;
    const minX = -w / 2;
    const maxX = w / 2;
    const minY = -h / 2;
    const maxY = h / 2;
    for (let x = Math.ceil(minX / spacing) * spacing; x <= maxX; x += spacing) {
      vertices.push(x, 0.006, minY, x, 0.006, maxY);
    }
    for (let y = Math.ceil(minY / spacing) * spacing; y <= maxY; y += spacing) {
      vertices.push(minX, 0.006, y, maxX, 0.006, y);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    grid = new THREE.LineSegments(geometry, gridMat);
    grid.frustumCulled = false;
    scene.add(grid);
    gridSize = { w, h };
  }

  function ensureFloor(w: number, h: number): void {
    ensureGrid(w, h);
    if (floor && floorSize.w === w && floorSize.h === h) return;
    if (floor) {
      scene.remove(floor);
      floor.geometry.dispose();
    }
    floor = new THREE.Mesh(new THREE.PlaneGeometry(w, h), floorMat);
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    floorSize = { w, h };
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

  const partGeometries: Record<EnemyPartShape, THREE.BufferGeometry> = {
    box: new THREE.BoxGeometry(1, 1, 1),
    sphere: new THREE.SphereGeometry(0.5, 16, 12),
    cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
    cone: new THREE.ConeGeometry(0.5, 1, 16),
  };
  interface PartPool { mesh: THREE.InstancedMesh; capacity: number }
  const partPools = new Map<EnemyPartShape, PartPool>();
  const partShapes: readonly EnemyPartShape[] = ['box', 'sphere', 'cylinder', 'cone'];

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

  function ensurePartCapacity(shape: EnemyPartShape, n: number): void {
    if (n <= 0) return;
    let pool = partPools.get(shape);
    if (!pool) {
      let initialCapacity = 16;
      while (initialCapacity < n) initialCapacity *= 2;
      const mesh = new THREE.InstancedMesh(partGeometries[shape], cubeMat, initialCapacity);
      configureInstancedMesh(mesh);
      pool = { mesh, capacity: initialCapacity };
      partPools.set(shape, pool);
      scene.add(mesh);
      return;
    }
    if (n <= pool.capacity) return;
    while (pool.capacity < n) pool.capacity *= 2;
    const next = new THREE.InstancedMesh(partGeometries[shape], cubeMat, pool.capacity);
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

  // Cache one canvas sprite per visible enemy; redraw only when its displayed HP changes.
  const actorStatuses = new Map<string, ActorStatusSprite>();
  function syncActorStatuses(view: ViewState): void {
    type StatusActor = ViewActor & { name: string; hp: number; maxHp: number };
    const actors = view.actors.filter((actor): actor is StatusActor =>
      isStatusPlateViewActor(actor)
      && actor.name !== undefined
      && actor.hp !== undefined
      && actor.maxHp !== undefined
      && actor.maxHp > 0,
    );
    const seen = new Set(actors.map((actor) => actor.id));

    if (actors.length > 0) {
      camera.updateMatrixWorld();
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const project = (world: THREE.Vector3): { x: number; y: number; z: number } => {
        const projected = world.clone().project(camera);
        return {
          x: (projected.x + 1) * viewport.width / 2,
          y: (1 - projected.y) * viewport.height / 2,
          z: projected.z,
        };
      };
      const pixelsPerWorld = (world: THREE.Vector3): number => {
        const depth = Math.max(0.1, -world.clone().applyMatrix4(camera.matrixWorldInverse).z);
        return (viewport.height / 2) / (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * depth);
      };

      // Existing map labels are obstacles too. Project their billboard bounds so
      // status plates do not cover scene instructions in either viewport shape.
      const labelObstacles: ScreenRect[] = [];
      for (const child of labelGroup.children) {
        const sprite = child as THREE.Sprite;
        const point = project(sprite.position);
        const ppu = pixelsPerWorld(sprite.position);
        const width = sprite.scale.x * ppu;
        const height = sprite.scale.y * ppu;
        labelObstacles.push({
          x: point.x - width / 2 - 3,
          y: point.y - height / 2 - 3,
          w: width + 6,
          h: height + 6,
        });
      }

      const actorObstacles: ScreenRect[] = [];
      const compact = viewport.width < 600;
      const plateHeight = compact ? 36 : 44;
      const anchors = actors.map((actor) => {
        const ground = new THREE.Vector3(actor.x, 0, actor.y);
        const top = new THREE.Vector3(actor.x, actorStatusTop(actor), actor.y);
        const groundScreen = project(ground);
        const topScreen = project(top);
        const ppu = pixelsPerWorld(ground);
        const actorWidth = Math.max(12, actor.half * 2 * ppu);
        const actorTop = Math.min(groundScreen.y, topScreen.y) - actorWidth / 2;
        const actorBottom = Math.max(groundScreen.y, topScreen.y) + actorWidth / 2;
        actorObstacles.push({
          x: groundScreen.x - actorWidth / 2 - 2,
          y: actorTop - 2,
          w: actorWidth + 4,
          h: actorBottom - actorTop + 4,
          weight: 2,
        });
        return {
          id: actor.id,
          x: groundScreen.x,
          y: groundScreen.y,
          radius: Math.max(12, Math.abs(groundScreen.y - topScreen.y) + actorWidth / 2 + 4),
          width: plateHeight * (256 / 96),
          height: plateHeight,
        };
      });
      const frame = view.focusRect ?? { x: 0, y: 0, w: view.arena.w, h: view.arena.h };
      const corners = [
        project(new THREE.Vector3(frame.x - frame.w / 2, 0, frame.y - frame.h / 2)),
        project(new THREE.Vector3(frame.x + frame.w / 2, 0, frame.y - frame.h / 2)),
        project(new THREE.Vector3(frame.x - frame.w / 2, 0, frame.y + frame.h / 2)),
        project(new THREE.Vector3(frame.x + frame.w / 2, 0, frame.y + frame.h / 2)),
      ];
      const bounds = {
        x: Math.min(...corners.map((corner) => corner.x)),
        y: Math.min(...corners.map((corner) => corner.y)),
        w: Math.max(...corners.map((corner) => corner.x)) - Math.min(...corners.map((corner) => corner.x)),
        h: Math.max(...corners.map((corner) => corner.y)) - Math.min(...corners.map((corner) => corner.y)),
      };
      const placements = layoutScreenPlates(
        anchors,
        [...labelObstacles, ...actorObstacles],
        viewport,
        bounds,
      );

      for (const actor of actors) {
        let status = actorStatuses.get(actor.id);
        if (!status) {
          status = createActorStatusSprite();
          actorStatuses.set(actor.id, status);
          scene.add(status.sprite);
        }
        const signature = `${actor.id}|${actor.kind}|${actor.name}|${Math.max(0, actor.hp)}|${actor.maxHp}`;
        if (status.signature !== signature) {
          drawActorStatusSprite(status, actor);
          status.texture.needsUpdate = true;
          status.signature = signature;
        }
        const rect = placements.get(actor.id);
        if (!rect) continue;

        // Unproject the desired screen center at the actor's depth. Sprite scale is
        // then converted back to world units, keeping text readable at any zoom.
        const reference = new THREE.Vector3(actor.x, actorStatusTop(actor), actor.y);
        const referenceNdc = reference.clone().project(camera);
        const centerX = rect.x + rect.w / 2;
        const centerY = rect.y + rect.h / 2;
        const world = new THREE.Vector3(
          centerX / viewport.width * 2 - 1,
          1 - centerY / viewport.height * 2,
          referenceNdc.z,
        ).unproject(camera);
        status.sprite.position.copy(world);
        const ppu = pixelsPerWorld(world);
        status.sprite.scale.set(rect.w / ppu, rect.h / ppu, 1);
        status.sprite.visible = true;
      }
    }

    for (const [id, status] of actorStatuses) {
      if (seen.has(id)) continue;
      scene.remove(status.sprite);
      status.texture.dispose();
      (status.sprite.material as THREE.SpriteMaterial).dispose();
      actorStatuses.delete(id);
    }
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

  let fittedArena = { w: 18, h: 12 };
  let follow: { x: number; y: number } | null = null;
  /** Requested whole-scene/court framing; portrait uses the follow fallback below. */
  let fitRect: { x: number; y: number; w: number; h: number } | null = null;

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
    const portraitOut = Math.min(3, Math.max(1, 1.45 / aspect));
    if (fitRect && !portrait) {
      // Fit a specific rectangle (the boss court during a fight): the whole fight
      // area — including off-player safe zones — stays on screen.
      const rectScale = Math.max(1, fitRect.w / 18, fitRect.h / 12);
      const zoom = rectScale * portraitOut;
      camera.position.set(fitRect.x, 13 * zoom, fitRect.y + 8.5 * zoom);
      camera.lookAt(fitRect.x, 0, fitRect.y);
    } else if (!fitRect && !portrait && fittedArena.w <= FIT_LIMIT_W && fittedArena.h <= FIT_LIMIT_H) {
      const arenaScale = Math.max(1, fittedArena.w / 18, fittedArena.h / 12);
      const zoom = arenaScale * portraitOut;
      camera.position.set(0, 13 * zoom, 8.5 * zoom);
      camera.lookAt(0, 0, 0);
    } else {
      // A wide scene/court cannot be fitted to a narrow portrait screen without
      // making the player tiny. Follow the player instead, with a bounded zoom.
      // This also avoids the unbounded camera distance (and far-plane clipping)
      // caused by multiplying every portrait fit by 1/aspect.
      const zoom = 1.15 * portraitOut;
      const fx = follow ? follow.x : fitRect?.x ?? 0;
      const fy = follow ? follow.y : fitRect?.y ?? 0;
      camera.position.set(fx, 13 * zoom, fy + 8.5 * zoom);
      camera.lookAt(fx, 0, fy);
    }
    camera.updateProjectionMatrix();
  }

  function resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w > 0 && h > 0 ? w / h : 1;
    fitCamera();
  }

  function render(view: ViewState): void {
    ensureFloor(view.arena.w, view.arena.h);
    const bigMap = view.arena.w > FIT_LIMIT_W || view.arena.h > FIT_LIMIT_H;
    const portrait = viewportAspect() < 1;
    const followsPlayer = bigMap || portrait;
    const fr = view.focusRect ?? null;
    const rectChanged =
      (fr?.x ?? null) !== (fitRect?.x ?? null) ||
      (fr?.y ?? null) !== (fitRect?.y ?? null) ||
      (fr?.w ?? null) !== (fitRect?.w ?? null) ||
      (fr?.h ?? null) !== (fitRect?.h ?? null);
    if (
      fittedArena.w !== view.arena.w ||
      fittedArena.h !== view.arena.h ||
      rectChanged ||
      (followsPlayer && (!follow || follow.x !== view.focus.x || follow.y !== view.focus.y))
    ) {
      fittedArena = { w: view.arena.w, h: view.arena.h };
      fitRect = fr ? { ...fr } : null;
      follow = followsPlayer ? { ...view.focus } : null;
      fitCamera();
    }

    // ---- Actors ----
    const partCounts: Record<EnemyPartShape, number> = { box: 0, sphere: 0, cylinder: 0, cone: 0 };
    for (const actor of view.actors) {
      for (const part of actor.parts ?? []) partCounts[part.shape]++;
    }
    for (const shape of partShapes) ensurePartCapacity(shape, partCounts[shape]);
    ensureCapacity(Math.max(1, view.actors.length));
    const partIndices: Record<EnemyPartShape, number> = { box: 0, sphere: 0, cylinder: 0, cone: 0 };
    let i = 0;
    for (const a of view.actors) {
      const pulse = a.alive ? Math.max(0, Math.min(1, a.pulse ?? 0)) : 0;
      const planarScale = a.alive ? 1 + pulse * 0.18 : 0.5;
      const verticalScale = a.alive ? 1 + pulse * 0.18 : 0.12;
      if (a.parts && a.parts.length > 0) {
        for (const part of a.parts) {
          const shape = part.shape;
          const index = partIndices[shape]++;
          tmpPosition.set(
            a.x + part.offset.x * planarScale,
            part.offset.z * verticalScale,
            a.y + part.offset.y * planarScale,
          );
          tmpQuaternion.setFromAxisAngle(upAxis, -((part.rotationYDeg ?? 0) * Math.PI) / 180);
          tmpScale.set(part.size.x * planarScale, part.size.z * verticalScale, part.size.y * planarScale);
          tmpMatrix.compose(tmpPosition, tmpQuaternion, tmpScale);
          const mesh = partPools.get(shape)!.mesh;
          mesh.setMatrixAt(index, tmpMatrix);
          mesh.setColorAt(index, tmpColor.setHex(a.alive ? part.color : 0x475569));
        }
        continue;
      }
      const isBoss = a.kind === 'boss';
      const baseHeight = isBoss ? 1.6 : a.kind === 'player' ? 0.8 + Math.sin(view.timeMs / 180) * 0.06 : 0.7;
      const height = a.alive ? baseHeight * (1 + pulse * 0.18) : 0.08;
      tmpMatrix.makeScale(a.half * 2, height, a.half * 2);
      tmpMatrix.setPosition(a.x, height / 2, a.y);
      cubeMesh.setMatrixAt(i, tmpMatrix);
      cubeMesh.setColorAt(i, tmpColor.setHex(a.alive ? a.color : 0x475569));
      i++;
    }
    cubeMesh.count = i;
    cubeMesh.instanceMatrix.needsUpdate = true;
    if (cubeMesh.instanceColor) cubeMesh.instanceColor.needsUpdate = true;
    for (const shape of partShapes) {
      const pool = partPools.get(shape);
      if (!pool) continue;
      pool.mesh.count = partIndices[shape];
      pool.mesh.instanceMatrix.needsUpdate = true;
      if (pool.mesh.instanceColor) pool.mesh.instanceColor.needsUpdate = true;
    }

    // ---- Target rings (presentation only; hazards and deployables are excluded) ----
    ensureTargetRingCapacity(Math.max(1, view.actors.length));
    let ringIndex = 0;
    for (const actor of view.actors) {
      if (!isTargetViewActor(actor)) continue;
      const ring = targetRings[ringIndex++];
      const radius = Math.max(0.65, actor.half * 1.8 + 0.25);
      ring.visible = true;
      ring.position.set(actor.x, 0.07, actor.y);
      ring.scale.set(radius, radius, 1);
      const material = ring.material as THREE.MeshBasicMaterial;
      material.color.setHex(actor.kind === 'boss' ? 0xf0abfc : 0xe2e8f0);
      material.opacity = actor.kind === 'boss' ? 0.7 : 0.5;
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

    // ---- Zones: circles first (danger / safe), then other shapes (cones/rings/lines/rects) ----
    let ci = 0;
    let ri = 0;
    for (const z of view.zones) {
      if (z.shape.shape === 'circle') {
        if (ci >= circles.length) continue;
        const cz = circles[ci++];
        const col = zoneColor(z.color);
        cz.group.visible = true;
        cz.group.renderOrder = zoneOrder(z.color, z.outline);
        // Safe zones sit visually above danger fills so both colours read at once.
        cz.group.position.set(z.offset?.x ?? 0, z.color === 'safe' ? 0.05 : z.color === 'danger' ? 0.03 : 0, z.offset?.y ?? 0);
        const r = z.radius > 0 ? z.radius : z.shape.radius;
        cz.group.scale.set(r, 1, r);
        (cz.fillMesh.material as THREE.MeshBasicMaterial).color.setHex(col);
        (cz.fillMesh.material as THREE.MeshBasicMaterial).opacity = z.opacity;
        (cz.line.material as THREE.LineBasicMaterial).color.setHex(col);
        (cz.line.material as THREE.LineBasicMaterial).opacity = 0.9;
        cz.line.visible = z.outline !== false;
        cz.ringMesh.visible = z.outline !== false;
      } else {
        if (ri >= rects.length) continue;
        const rz = rects[ri++];
        const col = zoneColor(z.color);
        const key = shapeKey(z.shape);
        if (rz.key !== key) {
          const g = shapeGeoFor(z.shape);
          rz.fill.geometry = g.fill;
          rz.edge.geometry = g.edge;
          rz.key = key;
        }
        rz.group.visible = true;
        rz.group.renderOrder = zoneOrder(z.color, z.outline);
        rz.group.position.set(z.offset?.x ?? 0, z.color === 'safe' ? 0.05 : z.color === 'danger' ? (z.outline === false ? 0.03 : 0.011) : 0.016, z.offset?.y ?? 0);
        rz.group.rotation.y = -((z.shape.rotationDeg ?? 0) * Math.PI) / 180;
        // Telegraph growth: non-circle shapes expand from their anchor point. The
        // view has already scaled the zone's local offset, so we scale the geometry
        // around its own origin only for shapes anchored at the origin (cones, caps).
        const scl = z.scale ?? 1;
        rz.group.scale.set(scl, 1, scl);
        rz.fillMat.color.setHex(col);
        rz.fillMat.opacity = z.opacity;
        rz.edgeMat.color.setHex(col);
        rz.edge.visible = z.outline !== false;
      }
    }
    for (; ci < circles.length; ci++) circles[ci].group.visible = false;
    for (; ri < rects.length; ri++) rects[ri].group.visible = false;

    refreshLabels(view);
    syncActorStatuses(view);
    renderer.render(scene, camera);
  }

  return {
    resize,
    render,
    dispose(): void {
      for (const child of [...labelGroup.children]) {
        const sprite = child as THREE.Sprite;
        const material = sprite.material as THREE.SpriteMaterial;
        material.map?.dispose();
        material.dispose();
      }
      labelGroup.clear();
      for (const g of shapeGeos.values()) {
        g.fill.dispose();
        g.edge.dispose();
      }
      shapeGeos.clear();
      for (const status of actorStatuses.values()) {
        scene.remove(status.sprite);
        status.texture.dispose();
        (status.sprite.material as THREE.SpriteMaterial).dispose();
      }
      actorStatuses.clear();
      if (grid) grid.geometry.dispose();
      gridMat.dispose();
      targetRingGeometry.dispose();
      for (const ring of targetRings) (ring.material as THREE.Material).dispose();
      targetRings.length = 0;
      apron.geometry.dispose();
      (apron.material as THREE.Material).dispose();
      wallGeo.dispose();
      wallMat.dispose();
      cubeGeo.dispose();
      for (const pool of partPools.values()) pool.mesh.dispose();
      partPools.clear();
      for (const geometry of Object.values(partGeometries)) geometry.dispose();
      cubeMat.dispose();
      renderer.dispose();
    },
  };
}
