// game/procedural-animation.ts
// Presentation-only procedural joint motion. This module has no renderer, DOM,
// gameplay movement, combat, or animation-clip dependencies.

import type { EnemyPartDef, EnemyPartVec3 } from '../engine/core/assembly.js';
import type { EnemyMotionCue } from './enemy-presentation.js';
import type {
  SkeletonDef,
  SkeletonJointPoseOverride,
  SkeletonPoseOptions,
} from '../engine/core/skeleton.js';

interface MotionVector { x: number; y: number }

export interface EnemyAnimationCast {
  animationId?: string;
  progress: number;
  stage?: 'telegraph' | 'active' | 'recovery';
}

export interface EnemyWholeActorMotion {
  offset: EnemyPartVec3;
  scale: EnemyPartVec3;
  rotationYDeg: number;
}

const IDENTITY_MOTION: EnemyWholeActorMotion = {
  offset: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
  rotationYDeg: 0,
};

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

/** Stable per-actor phase avoids a synchronized crowd while remaining deterministic. */
export function enemyAnimationPhase(id: string): number {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 10000) / 10000 * Math.PI * 2;
}

function castStyle(animationId: string | undefined): 'melee' | 'projectile' | 'summon' | 'support' | 'area' {
  const id = animationId?.toLowerCase() ?? '';
  if (/summon|call|raise|pack|cerberus|succubus|totem|cerberus/.test(id)) return 'summon';
  if (/heal|cleanse|bless|last_stand|light_strike|judgment/.test(id)) return 'support';
  if (/bolt|shot|arrow|ray|lance|projectile|return|long_shot|pierce|multishot|crossfire/.test(id)) return 'projectile';
  if (/cleave|rend|claw|slash|bash|strike|hit|charge|hook/.test(id)) return 'melee';
  return 'area';
}

/**
 * Whole-actor idle/walk/cast transform shared by legacy cubes and assembled parts.
 * It is deliberately independent of the simulation clock and never mutates actor state.
 */
export function enemyWholeActorMotion(
  motion: EnemyMotionCue | undefined,
  cast: EnemyAnimationCast | undefined,
  timeMs: number,
  noFlashing = false,
  phase = 0,
): EnemyWholeActorMotion {
  if (noFlashing || (timeMs === 0 && (!cast || cast.progress === 0))) return IDENTITY_MOTION;
  const seconds = (Number.isFinite(timeMs) ? timeMs : 0) / 1000;
  const speed = Math.max(0, motion?.speed ?? 0);
  const gait = Math.min(1, speed / 4);
  const direction = motion?.direction ?? { x: 0, y: 0 };
  const phaseSeconds = seconds * Math.PI * 2 + phase;
  const idle = Math.sin(phaseSeconds * 1.2) * 0.025;
  const walk = speed > 0.05 ? Math.abs(Math.sin(phaseSeconds * 2.2)) * 0.045 * gait : 0;
  const progress = clamp01(cast?.progress ?? 0);
  const stage = cast?.stage;
  const windup = stage === 'telegraph' ? Math.sin(progress * Math.PI / 2) : stage === 'active' ? 1 - progress : 0;
  const release = stage === 'active' ? Math.sin(progress * Math.PI) : stage === undefined ? Math.sin(progress * Math.PI) : 0;
  const recovery = stage === 'recovery' ? Math.sin(progress * Math.PI) * 0.25 : 0;
  const style = castStyle(cast?.animationId);
  const directionAmount = style === 'projectile' || style === 'melee' ? 0.16 : 0.06;
  const forward = release * directionAmount - windup * directionAmount * 0.45;
  const offset = {
    x: direction.x * forward,
    y: direction.y * forward,
    z: idle + walk - windup * 0.08 + release * 0.06 + recovery * 0.02,
  };
  const scale = {
    x: 1 + release * 0.08 - windup * 0.04,
    y: 1 + release * 0.08 - windup * 0.04,
    z: 1 - windup * 0.12 + release * 0.1,
  };
  const rotationYDeg = style === 'melee'
    ? -Math.sin(progress * Math.PI) * 24
    : style === 'projectile'
      ? Math.sin(progress * Math.PI) * 8
      : Math.sin(phaseSeconds * 0.7) * 2 + release * 4;
  return { offset, scale, rotationYDeg };
}

/** Apply the whole-actor transform to detached assembly parts, preserving content data. */
export function proceduralAssemblyMotion(
  parts: readonly EnemyPartDef[],
  motion: EnemyMotionCue | undefined,
  cast: EnemyAnimationCast | undefined,
  timeMs: number,
  noFlashing = false,
  phase = 0,
): EnemyPartDef[] {
  const whole = enemyWholeActorMotion(motion, cast, timeMs, noFlashing, phase);
  const angle = (whole.rotationYDeg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return parts.map((part) => {
    const x = part.offset.x * whole.scale.x;
    const y = part.offset.y * whole.scale.y;
    return {
      ...part,
      offset: {
        x: x * cos - y * sin + whole.offset.x,
        y: x * sin + y * cos + whole.offset.y,
        z: part.offset.z * whole.scale.z + whole.offset.z,
      },
      size: {
        x: part.size.x * whole.scale.x,
        y: part.size.y * whole.scale.y,
        z: part.size.z * whole.scale.z,
      },
      rotationYDeg: (part.rotationYDeg ?? 0) + whole.rotationYDeg,
    };
  });
}

function addVec(a: EnemyPartVec3, b: EnemyPartVec3): EnemyPartVec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/** Build optional joint overrides for the current view time and actor velocity. */
export function proceduralSkeletonPose(
  skeleton: SkeletonDef,
  velocity: MotionVector,
  timeMs: number,
  cast?: EnemyAnimationCast,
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

  if (cast) {
    const progress = Math.max(0, Math.min(1, cast.progress));
    const windup = cast.stage === 'telegraph' ? Math.sin(progress * Math.PI / 2) : cast.stage === 'active' ? 1 - progress : 0;
    const release = cast.stage === 'active' || cast.stage === undefined ? Math.sin(progress * Math.PI) : 0;
    const style = castStyle(cast.animationId);
    addOffset('spine', { x: 0, y: 0, z: -windup * 0.08 + release * 0.06 });
    addOffset('body', { x: 0, y: 0, z: -windup * 0.06 + release * 0.04 });
    if (style === 'melee') {
      addRotation('arm_left', -release * 32 + windup * 18);
      addRotation('arm_right', release * 32 - windup * 18);
    } else if (style === 'projectile') {
      addRotation('arm_left', windup * 22);
      addRotation('arm_right', -windup * 22);
      addOffset('head', { x: 0, y: -release * 0.08, z: 0 });
    } else if (style === 'summon' || style === 'support') {
      addRotation('arm_left', -release * 24);
      addRotation('arm_right', release * 24);
      addOffset('head', { x: 0, y: 0, z: release * 0.06 });
    }
    if (skeleton.kind === 'flyer') {
      const castFlap = (windup * 18 + release * 28) * (style === 'projectile' ? 1 : 0.5);
      addRotation('wing_left', castFlap);
      addRotation('wing_right', -castFlap);
    }
  }

  return { joints };
}
