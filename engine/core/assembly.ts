// engine/core/assembly.ts
// Data-only enemy assembly contracts. This module deliberately has no DOM, three.js,
// actor, or renderer imports: content authors describe original primitive parts, while
// live actor state and view models remain separate serializable data.

export type EnemyPartShape = 'box' | 'sphere' | 'cylinder' | 'cone';

/** Renderer-neutral identifiers for optional procedural geometry. */
export const ENEMY_PROCEDURAL_MESHES = ['capsule', 'faceted', 'wing', 'shell', 'shard'] as const;
export type EnemyProceduralMesh = typeof ENEMY_PROCEDURAL_MESHES[number];

export interface EnemyPartVec3 {
  /** World-plane X, in the same coordinates as Actor.pos.x. */
  x: number;
  /** World-plane Y, in the same coordinates as Actor.pos.y. */
  y: number;
  /** Height above the ground plane. */
  z: number;
}

/** One original geometric primitive. Sizes are full extents, not half-extents. */
export interface EnemyPartDef {
  id: string;
  shape: EnemyPartShape;
  /** Center relative to the actor origin, or to socketId when present; z is height. */
  offset: EnemyPartVec3;
  /** Full size on world X, world Y, and height Z. */
  size: EnemyPartVec3;
  /** Original hex color, e.g. 0x334155. No external texture or model reference. */
  color: number;
  /** Optional renderer-neutral procedural geometry; shape remains the fallback. */
  proceduralMesh?: EnemyProceduralMesh;
  /** Optional rotation around the vertical axis, in degrees. */
  rotationYDeg?: number;
  /** Optional socket in the referenced skeleton. Without it, offset is actor-local. */
  socketId?: string;
}

/** Reusable, serializable assembly definition embedded in an ActorDef. */
export interface EnemyAssemblyDef {
  id: string;
  parts: EnemyPartDef[];
  /** Optional reusable skeleton registry reference. */
  skeletonId?: string;
}

const SHAPES: readonly EnemyPartShape[] = ['box', 'sphere', 'cylinder', 'cone'];

export function isFiniteEnemyPartVec3(value: unknown): value is EnemyPartVec3 {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return ['x', 'y', 'z'].every((key) => typeof v[key] === 'number' && Number.isFinite(v[key] as number));
}

export function validateEnemyAssemblyDef(def: unknown): string[] {
  const errs: string[] = [];
  if (typeof def !== 'object' || def === null) return ['expected object'];
  const d = def as Record<string, unknown>;
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  if (d.skeletonId !== undefined && (typeof d.skeletonId !== 'string' || d.skeletonId.length === 0)) {
    errs.push('skeletonId must be a non-empty string when present');
  }
  if (!Array.isArray(d.parts) || d.parts.length === 0) {
    errs.push('parts must be a non-empty array');
    return errs;
  }
  const partIds = new Set<string>();
  d.parts.forEach((part, index) => {
    const path = `parts[${index}]`;
    if (typeof part !== 'object' || part === null) {
      errs.push(`${path} must be an object`);
      return;
    }
    const p = part as Record<string, unknown>;
    if (typeof p.id !== 'string' || p.id.length === 0) {
      errs.push(`${path}.id must be a non-empty string`);
    } else if (partIds.has(p.id)) {
      errs.push(`${path}.id must be unique within the assembly`);
    } else {
      partIds.add(p.id);
    }
    if (typeof p.shape !== 'string' || !SHAPES.includes(p.shape as EnemyPartShape)) {
      errs.push(`${path}.shape must be one of ${SHAPES.join('|')}`);
    }
    if (p.socketId !== undefined && (typeof p.socketId !== 'string' || p.socketId.length === 0)) {
      errs.push(`${path}.socketId must be a non-empty string when present`);
    }
    if (!isFiniteEnemyPartVec3(p.offset)) errs.push(`${path}.offset must contain finite x/y/z numbers`);
    if (!isFiniteEnemyPartVec3(p.size)) {
      errs.push(`${path}.size must contain finite x/y/z numbers`);
    } else {
      const size = p.size as EnemyPartVec3;
      if (size.x <= 0 || size.y <= 0 || size.z <= 0) errs.push(`${path}.size dimensions must be > 0`);
    }
    if (typeof p.color !== 'number' || !Number.isInteger(p.color) || p.color < 0 || p.color > 0xffffff) {
      errs.push(`${path}.color must be a 24-bit hex integer`);
    }
    if (p.proceduralMesh !== undefined
      && (typeof p.proceduralMesh !== 'string'
        || !ENEMY_PROCEDURAL_MESHES.includes(p.proceduralMesh as EnemyProceduralMesh))) {
      errs.push(`${path}.proceduralMesh must be one of ${ENEMY_PROCEDURAL_MESHES.join('|')}`);
    }
    if (p.rotationYDeg !== undefined && (typeof p.rotationYDeg !== 'number' || !Number.isFinite(p.rotationYDeg))) {
      errs.push(`${path}.rotationYDeg must be finite when present`);
    }
  });
  return errs;
}

/** Detach nested data so view models never share mutable content definition objects. */
export function cloneEnemyAssembly(def: EnemyAssemblyDef): EnemyAssemblyDef {
  return {
    id: def.id,
    ...(def.skeletonId !== undefined ? { skeletonId: def.skeletonId } : {}),
    parts: def.parts.map((part) => ({
      ...part,
      offset: { ...part.offset },
      size: { ...part.size },
    })),
  };
}

/** Construct an owned, validated assembly at content-authoring time. */
export function createEnemyAssembly(def: EnemyAssemblyDef): EnemyAssemblyDef {
  const errors = validateEnemyAssemblyDef(def);
  if (errors.length > 0) {
    throw new Error(`invalid enemy assembly '${def.id}': ${errors.join('; ')}`);
  }
  return cloneEnemyAssembly(def);
}
