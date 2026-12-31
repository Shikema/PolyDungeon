// game/assembly-view.ts
// View-only adapter for primitive assemblies. Gameplay Actor state remains untouched.

import type { Actor } from '../engine/sim/actor.js';
import type { DefinitionSet } from '../engine/core/definitions.js';
import type { EnemyPartDef } from '../engine/core/assembly.js';
import { cloneEnemyAssembly } from '../engine/core/assembly.js';
import { resolveEnemyAssemblyPose } from '../engine/core/skeleton.js';
import { proceduralSkeletonPose } from './procedural-animation.js';

/**
 * Primitive assemblies are authored with their front toward local -Y. Rotate the
 * resolved parts around the actor origin to present Actor.facing. This is deliberately
 * view-only: gameplay state and immutable content definitions are never mutated.
 */
function partsFacing(parts: EnemyPartDef[], facing: { x: number; y: number }): EnemyPartDef[] {
  const length = Math.hypot(facing.x, facing.y);
  if (!Number.isFinite(length) || length <= 1e-9) return parts;
  const fx = facing.x / length;
  const fy = facing.y / length;
  const degrees = (Math.atan2(fx, -fy) * 180) / Math.PI;
  if (Math.abs(degrees) <= 1e-9) return parts;
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return parts.map((part) => ({
    ...part,
    offset: {
      ...part.offset,
      x: part.offset.x * cos - part.offset.y * sin,
      y: part.offset.x * sin + part.offset.y * cos,
    },
    rotationYDeg: (part.rotationYDeg ?? 0) + degrees,
  }));
}

/** Return detached primitive parts ready for ViewActor, resolving sockets and optional procedural pose. */
export function assemblyViewParts(actor: Actor, defs: DefinitionSet, timeMs = 0): EnemyPartDef[] | undefined {
  const assembly = defs.actors.tryGet(actor.defId)?.assembly;
  if (!assembly) return undefined;
  if (!assembly.skeletonId) return partsFacing(cloneEnemyAssembly(assembly).parts, actor.facing);

  const skeleton = defs.skeletons.tryGet(assembly.skeletonId);
  if (!skeleton) throw new Error(`actor '${actor.id}' references missing skeleton '${assembly.skeletonId}'`);
  const pose = proceduralSkeletonPose(skeleton, actor.vel, timeMs);
  const resolved = resolveEnemyAssemblyPose(assembly, skeleton, pose).parts;
  return partsFacing(resolved, actor.facing);
}
