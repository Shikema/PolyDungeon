// game/assembly-view.ts
// View-only adapter for primitive assemblies. Gameplay Actor state remains untouched.

import type { Actor } from '../engine/sim/actor.js';
import type { DefinitionSet } from '../engine/core/definitions.js';
import type { EnemyPartDef } from '../engine/core/assembly.js';
import { cloneEnemyAssembly } from '../engine/core/assembly.js';
import { resolveEnemyAssemblyPose } from '../engine/core/skeleton.js';

/** Return detached primitive parts ready for ViewActor, resolving sockets when present. */
export function assemblyViewParts(actor: Actor, defs: DefinitionSet): EnemyPartDef[] | undefined {
  const assembly = defs.actors.tryGet(actor.defId)?.assembly;
  if (!assembly) return undefined;
  if (!assembly.skeletonId) return cloneEnemyAssembly(assembly).parts;

  const skeleton = defs.skeletons.tryGet(assembly.skeletonId);
  if (!skeleton) throw new Error(`actor '${actor.id}' references missing skeleton '${assembly.skeletonId}'`);
  return resolveEnemyAssemblyPose(assembly, skeleton).parts;
}
