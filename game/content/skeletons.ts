// game/content/skeletons.ts
// Original PolyDungeon skeleton/assembly content. These are stationary ordinary enemies;
// presentation animation lives in the view adapter; no gameplay locomotion, elite AI,
// or external assets are introduced here.

import type { ActorDef } from '../../engine/core/definitions.js';
import type { EnemyPartDef, EnemyPartShape, EnemyPartVec3 } from '../../engine/core/assembly.js';
import { createEnemyAssembly } from '../../engine/core/assembly.js';
import { createSkeleton } from '../../engine/core/skeleton.js';
import type { SkeletonDef, SkeletonJointDef, SkeletonSocketDef } from '../../engine/core/skeleton.js';

export const BIPED_SKELETON_ID = 'trial_biped_sentinel';
export const QUADRUPED_SKELETON_ID = 'trial_quadruped_sentinel';

function joint(id: string, offset: EnemyPartVec3, parentId?: string): SkeletonJointDef {
  return { id, offset: { ...offset }, ...(parentId !== undefined ? { parentId } : {}) };
}

function socket(id: string, jointId: string): SkeletonSocketDef {
  return { id, jointId };
}

function part(
  id: string,
  shape: EnemyPartShape,
  socketId: string,
  size: EnemyPartVec3,
  color: number,
  options: { offset?: EnemyPartVec3; rotationYDeg?: number } = {},
): EnemyPartDef {
  return {
    id,
    shape,
    socketId,
    offset: { ...(options.offset ?? { x: 0, y: 0, z: 0 }) },
    size: { ...size },
    color,
    ...(options.rotationYDeg !== undefined ? { rotationYDeg: options.rotationYDeg } : {}),
  };
}

export const BIPED_SKELETON = createSkeleton({
  id: BIPED_SKELETON_ID,
  kind: 'biped',
  joints: [
    joint('root', { x: 0, y: 0, z: 0 }),
    joint('hips', { x: 0, y: 0, z: 0.35 }, 'root'),
    joint('spine', { x: 0, y: 0, z: 0.2 }, 'hips'),
    joint('head', { x: 0, y: 0, z: 0.7 }, 'spine'),
    joint('visor', { x: 0, y: -0.31, z: 0.03 }, 'head'),
    joint('crest', { x: 0, y: 0.08, z: 0.45 }, 'head'),
    joint('arm_left', { x: -0.68, y: 0, z: 0.27 }, 'spine'),
    joint('arm_right', { x: 0.68, y: 0, z: 0.27 }, 'spine'),
    joint('leg_left', { x: -0.28, y: 0, z: 0 }, 'hips'),
    joint('leg_right', { x: 0.28, y: 0, z: 0 }, 'hips'),
  ],
  sockets: [
    socket('spine_socket', 'spine'),
    socket('head_socket', 'head'),
    socket('visor_socket', 'visor'),
    socket('crest_socket', 'crest'),
    socket('arm_left_socket', 'arm_left'),
    socket('arm_right_socket', 'arm_right'),
    socket('leg_left_socket', 'leg_left'),
    socket('leg_right_socket', 'leg_right'),
  ],
});

export const QUADRUPED_SKELETON = createSkeleton({
  id: QUADRUPED_SKELETON_ID,
  kind: 'quadruped',
  joints: [
    joint('root', { x: 0, y: 0, z: 0 }),
    joint('body', { x: 0, y: 0, z: 0.55 }, 'root'),
    joint('head', { x: 0, y: -0.65, z: 0.25 }, 'body'),
    joint('tail', { x: 0, y: 0.65, z: 0.1 }, 'body'),
    joint('leg_fl', { x: -0.45, y: -0.35, z: -0.25 }, 'body'),
    joint('leg_fr', { x: 0.45, y: -0.35, z: -0.25 }, 'body'),
    joint('leg_bl', { x: -0.45, y: 0.35, z: -0.25 }, 'body'),
    joint('leg_br', { x: 0.45, y: 0.35, z: -0.25 }, 'body'),
  ],
  sockets: [
    socket('body_socket', 'body'),
    socket('head_socket', 'head'),
    socket('tail_socket', 'tail'),
    socket('leg_fl_socket', 'leg_fl'),
    socket('leg_fr_socket', 'leg_fr'),
    socket('leg_bl_socket', 'leg_bl'),
    socket('leg_br_socket', 'leg_br'),
  ],
});

export const WORLD_SKELETONS: SkeletonDef[] = [BIPED_SKELETON, QUADRUPED_SKELETON];

export const WORLD_BIPED: ActorDef = {
  id: 'trial_biped',
  kind: 'enemy',
  team: 'enemy',
  maxHp: 80,
  radius: 0.7,
  speed: 0,
  assembly: createEnemyAssembly({
    id: 'trial_biped_assembly',
    skeletonId: BIPED_SKELETON_ID,
    parts: [
      part('core', 'cylinder', 'spine_socket', { x: 1.05, y: 0.9, z: 1.1 }, 0x475569),
      part('head', 'sphere', 'head_socket', { x: 0.62, y: 0.62, z: 0.58 }, 0x94a3b8),
      part('visor', 'box', 'visor_socket', { x: 0.42, y: 0.12, z: 0.16 }, 0x22d3ee),
      part('crest', 'cone', 'crest_socket', { x: 0.25, y: 0.45, z: 0.5 }, 0xf59e0b, { rotationYDeg: 45 }),
      part('shoulder_left', 'box', 'arm_left_socket', { x: 0.38, y: 0.65, z: 0.5 }, 0x64748b),
      part('shoulder_right', 'box', 'arm_right_socket', { x: 0.38, y: 0.65, z: 0.5 }, 0x64748b),
      part('leg_left', 'cylinder', 'leg_left_socket', { x: 0.28, y: 0.35, z: 0.7 }, 0x334155),
      part('leg_right', 'cylinder', 'leg_right_socket', { x: 0.28, y: 0.35, z: 0.7 }, 0x334155),
    ],
  }),
};

export const WORLD_QUADRUPED: ActorDef = {
  id: 'trial_quadruped',
  kind: 'enemy',
  team: 'enemy',
  maxHp: 80,
  radius: 0.7,
  speed: 0,
  assembly: createEnemyAssembly({
    id: 'trial_quadruped_assembly',
    skeletonId: QUADRUPED_SKELETON_ID,
    parts: [
      part('body', 'cylinder', 'body_socket', { x: 1.25, y: 1, z: 0.75 }, 0x475569),
      part('shell', 'box', 'body_socket', { x: 1, y: 0.8, z: 0.18 }, 0x64748b, {
        offset: { x: 0, y: 0, z: 0.45 },
      }),
      part('head', 'sphere', 'head_socket', { x: 0.65, y: 0.65, z: 0.55 }, 0x94a3b8),
      part('tail', 'cone', 'tail_socket', { x: 0.25, y: 0.25, z: 0.6 }, 0xf59e0b, { rotationYDeg: 45 }),
      part('leg_fl', 'box', 'leg_fl_socket', { x: 0.25, y: 0.3, z: 0.6 }, 0x334155),
      part('leg_fr', 'box', 'leg_fr_socket', { x: 0.25, y: 0.3, z: 0.6 }, 0x334155),
      part('leg_bl', 'box', 'leg_bl_socket', { x: 0.25, y: 0.3, z: 0.6 }, 0x334155),
      part('leg_br', 'box', 'leg_br_socket', { x: 0.25, y: 0.3, z: 0.6 }, 0x334155),
    ],
  }),
};
