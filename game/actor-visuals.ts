// Presentation-only, reusable primitive models for actors without authored assemblies.
// This module never reads or writes combat state: it only turns the existing Actor and
// ViewActor metadata into detached parts consumed by the render adapters.

import type { Actor } from '../engine/sim/actor.js';
import type { EnemyPartDef, EnemyPartVec3 } from '../engine/core/assembly.js';
import { partsFacing } from './assembly-view.js';
import {
  enemyAnimationPhase,
  proceduralAssemblyMotion,
} from './procedural-animation.js';
import type { ViewActor } from './view-state.js';

function vec(x: number, y: number, z: number): EnemyPartVec3 {
  return { x, y, z };
}

function part(
  id: string,
  shape: EnemyPartDef['shape'],
  offset: EnemyPartVec3,
  size: EnemyPartVec3,
  color: number,
  proceduralMesh?: EnemyPartDef['proceduralMesh'],
): EnemyPartDef {
  return {
    id,
    shape,
    offset,
    size,
    color,
    ...(proceduralMesh ? { proceduralMesh } : {}),
  };
}

function scaledParts(parts: EnemyPartDef[], scale: number): EnemyPartDef[] {
  return parts.map((item) => ({
    ...item,
    offset: vec(item.offset.x * scale, item.offset.y * scale, item.offset.z * scale),
    size: vec(item.size.x * scale, item.size.y * scale, item.size.z * scale),
  }));
}

/**
 * A deliberately simple articulated silhouette, built from the same primitive
 * vocabulary as authored enemy assemblies. The front is local -Y, matching
 * assembly-view.ts. Keeping the model data-only makes it usable by both renderers.
 */
function humanoidModel(
  kind: 'player' | 'boss' | 'elite' | 'dummy' | 'minion' | 'merchant',
  primary: number,
  accent: number,
): EnemyPartDef[] {
  const boss = kind === 'boss' || kind === 'elite';
  const minion = kind === 'minion';
  const merchant = kind === 'merchant';
  const armor = merchant ? 0xd6a84f : primary;
  const limb = boss ? 0x334155 : minion ? 0x7c2d12 : 0x475569;
  const skin = boss ? 0x94a3b8 : minion ? 0xfb923c : 0xcbd5e1;
  const parts: EnemyPartDef[] = [
    part('leg_left', 'cylinder', vec(-0.24, 0, 0.34), vec(0.3, 0.32, 0.68), limb, 'capsule'),
    part('leg_right', 'cylinder', vec(0.24, 0, 0.34), vec(0.3, 0.32, 0.68), limb, 'capsule'),
    part('torso', 'cylinder', vec(0, 0, 1.0), vec(boss ? 1.2 : 0.86, boss ? 0.82 : 0.58, boss ? 1.12 : 0.88), armor, 'capsule'),
    part('belt', 'box', vec(0, 0, 0.65), vec(boss ? 1.0 : 0.72, 0.62, 0.16), accent),
    part('shoulder_left', 'box', vec(-0.58, 0, 1.22), vec(0.38, 0.5, 0.38), limb),
    part('shoulder_right', 'box', vec(0.58, 0, 1.22), vec(0.38, 0.5, 0.38), limb),
    part('arm_left', 'cylinder', vec(-0.6, 0, 0.88), vec(0.24, 0.26, 0.66), skin, 'capsule'),
    part('arm_right', 'cylinder', vec(0.6, 0, 0.88), vec(0.24, 0.26, 0.66), skin, 'capsule'),
    part('head', 'sphere', vec(0, -0.02, 1.62), vec(0.56, 0.54, 0.54), skin, 'faceted'),
    part('visor', 'box', vec(0, -0.31, 1.64), vec(0.38, 0.1, 0.14), accent),
    part('crest', 'cone', vec(0, 0.06, 1.98), vec(0.24, 0.3, boss ? 0.62 : 0.36), accent, 'shard'),
    // A front chest/core gives the camera a clear facing cue rather than a featureless cube.
    part('core', 'sphere', vec(0, -0.36, 1.03), vec(0.3, 0.12, 0.3), accent),
  ];
  if (boss) {
    parts.push(
      part('horn_left', 'cone', vec(-0.34, 0.04, 2.02), vec(0.22, 0.22, 0.62), 0xfbbf24, 'shard'),
      part('horn_right', 'cone', vec(0.34, 0.04, 2.02), vec(0.22, 0.22, 0.62), 0xfbbf24, 'shard'),
      part('chest_plate', 'box', vec(0, -0.46, 1.18), vec(0.72, 0.12, 0.52), 0x1e293b),
    );
  }
  if (minion) {
    parts.push(part('tail', 'cone', vec(0, 0.42, 0.72), vec(0.2, 0.5, 0.42), accent, 'shard'));
  }
  return parts;
}

function modelScale(actor: Actor, viewActor: ViewActor): number {
  if (actor.kind === 'boss') return 1.22;
  if (actor.kind === 'elite') return 1.12;
  if (actor.kind === 'minion') return 0.78;
  if (actor.kind === 'player') return 1;
  // Keep small training targets and ordinary mobs readable without making them huge.
  return Math.max(0.72, Math.min(1.05, viewActor.half / 0.62));
}

function fallbackParts(actor: Actor, viewActor: ViewActor): EnemyPartDef[] | undefined {
  if (viewActor.groundZone) return undefined;
  const kind = actor.kind === 'player'
    ? 'player'
    : actor.kind === 'boss'
      ? 'boss'
      : actor.kind === 'elite'
        ? 'elite'
        : actor.kind === 'minion'
          ? 'minion'
          : actor.kind === 'merchant'
            ? 'merchant'
            : 'dummy';
  const primary = viewActor.color || (kind === 'player' ? 0x3b82f6 : 0x94a3b8);
  const accent = kind === 'player'
    ? 0x67e8f9
    : kind === 'boss'
      ? 0xf0abfc
      : kind === 'elite'
        ? 0xfde047
        : kind === 'minion'
          ? 0xf97316
          : 0xef4444;
  return scaledParts(humanoidModel(kind, primary, accent), modelScale(actor, viewActor));
}

/** Provide a readable fallback body without replacing authored assembly metadata. */
export function readableActorFallbackParts(
  actor: Actor,
  viewActor: ViewActor,
  timeMs: number,
  noFlashing: boolean,
): EnemyPartDef[] | undefined {
  if (viewActor.groundZone) return undefined;
  const fallback = fallbackParts(actor, viewActor);
  if (!fallback) return undefined;
  return proceduralAssemblyMotion(
    partsFacing(fallback, actor.facing),
    viewActor.motion,
    viewActor.patternCast ?? viewActor.cast,
    timeMs,
    noFlashing,
    enemyAnimationPhase(actor.id),
  );
}
