// game/procedural-animation.ts
// Presentation-only procedural joint motion. This module has no renderer, DOM,
// gameplay movement, combat, or animation-clip dependencies.

import type { EnemyPartVec3 } from '../engine/core/assembly.js';
import type {
  SkeletonDef,
  SkeletonJointPoseOverride,
  SkeletonPoseOptions,
} from '../engine/core/skeleton.js';

interface MotionVector { x: number; y: number }

function addVec(a: EnemyPartVec3, b: EnemyPartVec3): EnemyPartVec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/** Build optional joint overrides for the current view time and actor velocity. */
export function proceduralSkeletonPose(
  skeleton: SkeletonDef,
  velocity: MotionVector,
  timeMs: number,
): Required<SkeletonPoseOptions> {
  const joints: Record<string, SkeletonJointPoseOverride> = {};
  const seconds = (Number.isFinite(timeMs) ? timeMs : 0) / 1000;
  const speed = Math.hypot(velocity.x, velocity.y);
  const moving = speed > 0.05;
  const gait = Math.min(1, speed / 4);
  const phase = seconds * Math.PI * 2 * 2.2;
  const idleBob = Math.sin(seconds * Math.PI * 2 * 1.2) * 0.015;
  const jointIds = new Set(skeleton.joints.map((joint) => joint.id));

  function addOffset(id: string, offset: EnemyPartVec3): void {
    if (!jointIds.has(id) || (offset.x === 0 && offset.y === 0 && offset.z === 0)) return;
    const current = joints[id];
    joints[id] = {
      ...current,
      offset: current?.offset ? addVec(current.offset, offset) : { ...offset },
    };
  }

  function addRotation(id: string, rotationYDeg: number): void {
    if (!jointIds.has(id) || rotationYDeg === 0) return;
    joints[id] = { ...joints[id], rotationYDeg: (joints[id]?.rotationYDeg ?? 0) + rotationYDeg };
  }

  if (skeleton.kind === 'biped') {
    const walkBob = moving ? Math.abs(Math.sin(phase)) * 0.025 * gait : 0;
    addOffset('spine', { x: 0, y: 0, z: idleBob + walkBob });
    if (moving) {
      const swing = Math.sin(phase) * 0.18 * gait;
      addOffset('leg_left', { x: 0, y: swing, z: Math.max(0, Math.sin(phase)) * 0.08 * gait });
      addOffset('leg_right', { x: 0, y: -swing, z: Math.max(0, -Math.sin(phase)) * 0.08 * gait });
      addOffset('arm_left', { x: 0, y: -swing * 0.6, z: 0 });
      addOffset('arm_right', { x: 0, y: swing * 0.6, z: 0 });
    }
  } else if (skeleton.kind === 'quadruped') {
    const walkBob = moving ? Math.abs(Math.sin(phase)) * 0.02 * gait : 0;
    addOffset('body', { x: 0, y: 0, z: idleBob + walkBob });
    if (moving) {
      const swing = Math.sin(phase) * 0.16 * gait;
      const liftA = Math.max(0, Math.sin(phase)) * 0.07 * gait;
      const liftB = Math.max(0, -Math.sin(phase)) * 0.07 * gait;
      // Diagonal pairs move together: FL+BR and FR+BL.
      addOffset('leg_fl', { x: 0, y: swing, z: liftA });
      addOffset('leg_br', { x: 0, y: swing, z: liftA });
      addOffset('leg_fr', { x: 0, y: -swing, z: liftB });
      addOffset('leg_bl', { x: 0, y: -swing, z: liftB });
    }
  } else if (skeleton.kind === 'flyer') {
    addOffset('body', { x: 0, y: 0, z: Math.sin(seconds * Math.PI * 2 * 1.8) * 0.08 });
    const flap = Math.sin(seconds * Math.PI * 2 * 3) * (moving ? 35 : 20);
    addRotation('wing_left', flap);
    addRotation('wing_right', -flap);
  } else if (skeleton.kind === 'crawler') {
    addOffset('body', { x: 0, y: 0, z: idleBob * 0.5 });
    skeleton.joints.forEach((joint, index) => {
      if (!joint.id.startsWith('leg_') && !joint.id.startsWith('segment_')) return;
      const wave = Math.sin(phase + index * 0.8) * 0.12 * (moving ? gait : 0.25);
      addOffset(joint.id, { x: 0, y: wave, z: Math.max(0, wave) * 0.2 });
    });
  }

  return { joints };
}
