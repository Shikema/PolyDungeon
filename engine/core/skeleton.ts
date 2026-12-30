// engine/core/skeleton.ts
// Data-only skeleton hierarchy and static attachment resolution. No DOM, three.js,
// animation clips, skinning, actor state, or gameplay rules live in this module.

import type { EnemyAssemblyDef, EnemyPartDef, EnemyPartVec3 } from './assembly.js';
import { cloneEnemyAssembly, isFiniteEnemyPartVec3, validateEnemyAssemblyDef } from './assembly.js';

export type SkeletonKind = 'biped' | 'quadruped' | 'flyer' | 'crawler';

export interface SkeletonJointDef {
  id: string;
  /** Absent only for the single root joint. Offsets are relative to the parent. */
  parentId?: string;
  offset: EnemyPartVec3;
  /** Rest rotation around the vertical axis, in degrees. */
  rotationYDeg?: number;
}

export interface SkeletonSocketDef {
  id: string;
  jointId: string;
  /** Socket offset relative to its joint. */
  offset?: EnemyPartVec3;
  /** Socket rotation relative to its joint, in degrees. */
  rotationYDeg?: number;
}

/** Serializable skeleton definition; parts remain separate primitive data. */
export interface SkeletonDef {
  id: string;
  kind: SkeletonKind;
  joints: SkeletonJointDef[];
  sockets: SkeletonSocketDef[];
}

const SKELETON_KINDS: readonly SkeletonKind[] = ['biped', 'quadruped', 'flyer', 'crawler'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function validRotation(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

export function validateSkeletonDef(def: unknown): string[] {
  const errs: string[] = [];
  if (!isRecord(def)) return ['expected object'];
  if (typeof def.id !== 'string' || def.id.length === 0) errs.push('id must be a non-empty string');
  if (typeof def.kind !== 'string' || !SKELETON_KINDS.includes(def.kind as SkeletonKind)) {
    errs.push(`kind must be one of ${SKELETON_KINDS.join('|')}`);
  }
  if (!Array.isArray(def.joints) || def.joints.length === 0) {
    errs.push('joints must be a non-empty array');
  }
  if (!Array.isArray(def.sockets)) errs.push('sockets must be an array');

  const joints = Array.isArray(def.joints) ? def.joints : [];
  const jointIds = new Set<string>();
  const jointById = new Map<string, SkeletonJointDef>();
  joints.forEach((raw, index) => {
    const path = `joints[${index}]`;
    if (!isRecord(raw)) {
      errs.push(`${path} must be an object`);
      return;
    }
    const joint = raw as unknown as SkeletonJointDef;
    if (typeof joint.id !== 'string' || joint.id.length === 0) {
      errs.push(`${path}.id must be a non-empty string`);
    } else if (jointIds.has(joint.id)) {
      errs.push(`${path}.id must be unique within the skeleton`);
    } else {
      jointIds.add(joint.id);
      jointById.set(joint.id, joint);
    }
    if (joint.parentId !== undefined && (typeof joint.parentId !== 'string' || joint.parentId.length === 0)) {
      errs.push(`${path}.parentId must be a non-empty string when present`);
    }
    if (!isFiniteEnemyPartVec3(joint.offset)) errs.push(`${path}.offset must contain finite x/y/z numbers`);
    if (!validRotation(joint.rotationYDeg)) errs.push(`${path}.rotationYDeg must be finite when present`);
  });

  joints.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    const joint = raw as unknown as SkeletonJointDef;
    if (typeof joint.parentId === 'string' && joint.parentId.length > 0 && !jointIds.has(joint.parentId)) {
      errs.push(`joints[${index}].parentId references missing joint '${joint.parentId}'`);
    }
  });

  const roots = joints.filter((raw) => isRecord(raw) && (raw as unknown as SkeletonJointDef).parentId === undefined);
  if (joints.length > 0 && roots.length !== 1) errs.push('skeleton must have exactly one root joint');

  // Follow parent links with a per-joint visited set to detect cycles without recursion.
  for (const joint of jointById.values()) {
    const visited = new Set<string>();
    let current: SkeletonJointDef | undefined = joint;
    while (current?.parentId !== undefined) {
      if (visited.has(current.id)) {
        errs.push(`joint hierarchy contains a cycle at '${current.id}'`);
        break;
      }
      visited.add(current.id);
      current = jointById.get(current.parentId);
    }
  }

  const sockets = Array.isArray(def.sockets) ? def.sockets : [];
  const socketIds = new Set<string>();
  sockets.forEach((raw, index) => {
    const path = `sockets[${index}]`;
    if (!isRecord(raw)) {
      errs.push(`${path} must be an object`);
      return;
    }
    const socket = raw as unknown as SkeletonSocketDef;
    if (typeof socket.id !== 'string' || socket.id.length === 0) {
      errs.push(`${path}.id must be a non-empty string`);
    } else if (socketIds.has(socket.id)) {
      errs.push(`${path}.id must be unique within the skeleton`);
    } else {
      socketIds.add(socket.id);
    }
    if (typeof socket.jointId !== 'string' || socket.jointId.length === 0) {
      errs.push(`${path}.jointId must be a non-empty string`);
    } else if (!jointIds.has(socket.jointId)) {
      errs.push(`${path}.jointId references missing joint '${socket.jointId}'`);
    }
    if (socket.offset !== undefined && !isFiniteEnemyPartVec3(socket.offset)) {
      errs.push(`${path}.offset must contain finite x/y/z numbers when present`);
    }
    if (!validRotation(socket.rotationYDeg)) errs.push(`${path}.rotationYDeg must be finite when present`);
  });
  return errs;
}

export function cloneSkeleton(def: SkeletonDef): SkeletonDef {
  return {
    id: def.id,
    kind: def.kind,
    joints: def.joints.map((joint) => ({ ...joint, offset: { ...joint.offset } })),
    sockets: def.sockets.map((socket) => ({
      ...socket,
      ...(socket.offset ? { offset: { ...socket.offset } } : {}),
    })),
  };
}

export function createSkeleton(def: SkeletonDef): SkeletonDef {
  const errors = validateSkeletonDef(def);
  if (errors.length > 0) {
    const id = isRecord(def) && typeof def.id === 'string' ? def.id : '<unknown>';
    throw new Error(`invalid skeleton '${id}': ${errors.join('; ')}`);
  }
  return cloneSkeleton(def);
}

interface Pose {
  offset: EnemyPartVec3;
  rotationYDeg: number;
}

export interface SkeletonJointPoseOverride {
  /** Additional local offset relative to the rest joint offset. */
  offset?: EnemyPartVec3;
  /** Additional local rotation around the vertical axis, in degrees. */
  rotationYDeg?: number;
}

export interface SkeletonPoseOptions {
  joints?: Readonly<Record<string, SkeletonJointPoseOverride>>;
}

const ZERO: EnemyPartVec3 = { x: 0, y: 0, z: 0 };

function identityPose(): Pose {
  return { offset: { ...ZERO }, rotationYDeg: 0 };
}

function addVec(a: EnemyPartVec3, b: EnemyPartVec3): EnemyPartVec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/** Positive rotation turns ground-plane +X toward +Y; Z remains height. */
function rotateVertical(value: EnemyPartVec3, degrees: number): EnemyPartVec3 {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: value.x * cos - value.y * sin,
    y: value.x * sin + value.y * cos,
    z: value.z,
  };
}

function compose(parent: Pose, offset: EnemyPartVec3, rotationYDeg = 0): Pose {
  return {
    offset: addVec(parent.offset, rotateVertical(offset, parent.rotationYDeg)),
    rotationYDeg: parent.rotationYDeg + rotationYDeg,
  };
}

function clonePart(part: EnemyPartDef): EnemyPartDef {
  return { ...part, offset: { ...part.offset }, size: { ...part.size } };
}

/**
 * Resolve an assembly against a skeleton without mutating either definition.
 * Socketed part offsets are relative to their socket; unattached parts retain
 * their existing actor-local offset. Optional joint overrides add presentation-only
 * local transforms. Resolved socket references are removed so passing the result
 * through this function again cannot apply the pose twice.
 */
export function resolveEnemyAssemblyPose(
  assembly: EnemyAssemblyDef,
  skeleton: SkeletonDef,
  options: SkeletonPoseOptions = {},
): EnemyAssemblyDef {
  const skeletonErrors = validateSkeletonDef(skeleton);
  if (skeletonErrors.length > 0) throw new Error(`invalid skeleton '${skeleton.id}': ${skeletonErrors.join('; ')}`);
  const assemblyErrors = validateEnemyAssemblyDef(assembly);
  if (assemblyErrors.length > 0) throw new Error(`invalid enemy assembly '${assembly.id}': ${assemblyErrors.join('; ')}`);
  if (assembly.skeletonId && assembly.skeletonId !== skeleton.id) {
    throw new Error(`assembly '${assembly.id}' references skeleton '${assembly.skeletonId}', not '${skeleton.id}'`);
  }

  const jointById = new Map(skeleton.joints.map((joint) => [joint.id, joint]));
  const socketById = new Map(skeleton.sockets.map((socket) => [socket.id, socket]));
  const jointPoses = new Map<string, Pose>();
  const resolving = new Set<string>();

  function resolveJoint(id: string): Pose {
    const cached = jointPoses.get(id);
    if (cached) return cached;
    const joint = jointById.get(id);
    if (!joint) throw new Error(`skeleton '${skeleton.id}' references missing joint '${id}'`);
    if (resolving.has(id)) throw new Error(`skeleton '${skeleton.id}' contains a joint cycle at '${id}'`);
    resolving.add(id);
    const parent = joint.parentId ? resolveJoint(joint.parentId) : identityPose();
    const override = options.joints?.[id];
    const offset = override?.offset ? addVec(joint.offset, override.offset) : joint.offset;
    const rotationYDeg = (joint.rotationYDeg ?? 0) + (override?.rotationYDeg ?? 0);
    const pose = compose(parent, offset, rotationYDeg);
    resolving.delete(id);
    jointPoses.set(id, pose);
    return pose;
  }

  const resolvedParts = assembly.parts.map((part): EnemyPartDef => {
    const cloned = clonePart(part);
    if (!part.socketId) return cloned;
    if (!assembly.skeletonId) throw new Error(`part '${part.id}' has socketId but assembly has no skeletonId`);
    const socket = socketById.get(part.socketId);
    if (!socket) throw new Error(`skeleton '${skeleton.id}' references missing socket '${part.socketId}'`);
    const socketPose = compose(resolveJoint(socket.jointId), socket.offset ?? ZERO, socket.rotationYDeg ?? 0);
    const pose = compose(socketPose, part.offset, part.rotationYDeg ?? 0);
    const { socketId: _socketId, ...partWithoutSocket } = cloned;
    return { ...partWithoutSocket, offset: pose.offset, rotationYDeg: pose.rotationYDeg };
  });

  return { ...cloneEnemyAssembly(assembly), parts: resolvedParts };
}
