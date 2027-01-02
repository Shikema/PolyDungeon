// game/assembly-view.ts
// View-only adapter for primitive assemblies. Gameplay Actor state remains untouched.

import type { Actor } from '../engine/sim/actor.js';
import type { DefinitionSet } from '../engine/core/definitions.js';
import type { EnemyPartDef } from '../engine/core/assembly.js';
import { cloneEnemyAssembly } from '../engine/core/assembly.js';
import { resolveEnemyAssemblyPose } from '../engine/core/skeleton.js';
import {
  enemyAnimationPhase,
  proceduralAssemblyMotion,
  proceduralSkeletonPose,
  type EnemyAnimationCast,
} from './procedural-animation.js';
import type { EnemyMotionCue } from './enemy-presentation.js';

export interface AssemblyViewAnimationOptions {
  motion?: EnemyMotionCue;
  cast?: EnemyAnimationCast;
  noFlashing?: boolean;
}

/**
 * Primitive assemblies are authored with their front toward local -Y. Rotate the
 * resolved parts around the actor origin to present Actor.facing. This is deliberately
 * view-only: gameplay state and immutable content definitions are never mutated.
 */
export function partsFacing(parts: EnemyPartDef[], facing: { x: number; y: number }): EnemyPartDef[] {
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
export function assemblyViewParts(
  actor: Actor,
  defs: DefinitionSet,
  timeMs = 0,
  animation: AssemblyViewAnimationOptions = {},
): EnemyPartDef[] | undefined {
  const assembly = defs.actors.tryGet(actor.defId)?.assembly;
  if (!assembly) return undefined;
  let parts: EnemyPartDef[];
  if (!assembly.skeletonId) {
    parts = cloneEnemyAssembly(assembly).parts;
  } else {
    const skeleton = defs.skeletons.tryGet(assembly.skeletonId);
    if (!skeleton) throw new Error(`actor '${actor.id}' references missing skeleton '${assembly.skeletonId}'`);
    const pose = proceduralSkeletonPose(
      skeleton,
      actor.vel,
      animation.noFlashing ? 0 : timeMs,
      animation.noFlashing ? undefined : animation.cast,
    );
    const resolved = resolveEnemyAssemblyPose(assembly, skeleton, pose).parts;
    parts = resolved;
  }
  parts = partsFacing(parts, actor.facing);
  // Existing callers that only resolve a static assembly keep their exact result.
  // Scene adapters opt in by supplying enemy motion/cast/accessibility metadata.
  if (animation.motion || animation.cast || animation.noFlashing !== undefined) {
    return proceduralAssemblyMotion(
      parts,
      animation.motion,
      animation.cast,
      timeMs,
      animation.noFlashing === true,
      enemyAnimationPhase(actor.id),
    );
  }
  return parts;
}
