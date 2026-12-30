// tests/unit/skeleton.test.ts
// Data-only skeleton contracts and static attachment resolution. No animation or
// gameplay locomotion is introduced by these tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ActorDef } from '../../engine/core/definitions.js';
import { createDefinitionSet } from '../../engine/core/definitions.js';
import type { EnemyAssemblyDef, EnemyPartDef } from '../../engine/core/assembly.js';
import {
  createSkeleton,
  resolveEnemyAssemblyPose,
  validateSkeletonDef,
  type SkeletonDef,
} from '../../engine/core/skeleton.js';

function skeleton(): SkeletonDef {
  return {
    id: 'test_biped',
    kind: 'biped',
    joints: [
      { id: 'root', offset: { x: 0, y: 0, z: 0 } },
      { id: 'spine', parentId: 'root', offset: { x: 1, y: 0, z: 0 } },
      { id: 'head', parentId: 'spine', offset: { x: 0, y: 2, z: 0 }, rotationYDeg: 90 },
    ],
    sockets: [
      { id: 'head_socket', jointId: 'head', offset: { x: 0, y: 0, z: 1 } },
      { id: 'root_socket', jointId: 'root' },
    ],
  };
}

function part(overrides: Partial<EnemyPartDef> = {}): EnemyPartDef {
  return {
    id: 'part',
    shape: 'box',
    offset: { x: 0, y: 0, z: 0 },
    size: { x: 1, y: 1, z: 1 },
    color: 0x334155,
    ...overrides,
  };
}

function assembly(): EnemyAssemblyDef {
  return {
    id: 'test_assembly',
    skeletonId: 'test_biped',
    parts: [
      part({ id: 'legacy', offset: { x: 9, y: 8, z: 7 } }),
      part({ id: 'attached', socketId: 'head_socket', offset: { x: 1, y: 0, z: 0 }, rotationYDeg: 90 }),
    ],
  };
}

function actorDef(assemblyValue: EnemyAssemblyDef, id = 'test_enemy'): ActorDef {
  return { id, kind: 'enemy', team: 'enemy', maxHp: 20, radius: 1, speed: 0, assembly: assemblyValue };
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function closeVec(actual: { x: number; y: number; z: number }, expected: { x: number; y: number; z: number }): void {
  assert.ok(Math.abs(actual.x - expected.x) < 1e-9, `x: ${actual.x} != ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) < 1e-9, `y: ${actual.y} != ${expected.y}`);
  assert.ok(Math.abs(actual.z - expected.z) < 1e-9, `z: ${actual.z} != ${expected.z}`);
}

test('skeleton: valid hierarchy passes and constructor clones nested data', () => {
  const source = skeleton();
  assert.deepEqual(validateSkeletonDef(source), []);
  const constructed = createSkeleton(source);
  assert.notEqual(constructed, source);
  assert.notEqual(constructed.joints[1], source.joints[1]);
  assert.notEqual(constructed.joints[1].offset, source.joints[1].offset);
  constructed.joints[1].offset.x = 99;
  assert.equal(source.joints[1].offset.x, 1);
});

test('skeleton: malformed hierarchy and sockets are rejected', () => {
  const value = copy(skeleton()) as unknown as Record<string, any>;
  value.joints[1].id = 'root';
  value.joints[2].parentId = 'missing';
  value.sockets[0].jointId = 'missing';
  value.sockets[1].id = 'head_socket';
  const errors = validateSkeletonDef(value);
  assert.ok(errors.some((error) => error.includes('joints[1].id must be unique')));
  assert.ok(errors.some((error) => error.includes("parentId references missing joint 'missing'")));
  assert.ok(errors.some((error) => error.includes("jointId references missing joint 'missing'")));
  assert.ok(errors.some((error) => error.includes('sockets[1].id must be unique')));
});

test('skeleton: cycles and multiple roots are rejected', () => {
  const cyclic = copy(skeleton());
  cyclic.joints[0].parentId = 'head';
  assert.ok(validateSkeletonDef(cyclic).some((error) => error.includes('cycle')));

  const multipleRoots = copy(skeleton());
  multipleRoots.joints.push({ id: 'other_root', offset: { x: 0, y: 0, z: 0 } });
  assert.ok(validateSkeletonDef(multipleRoots).some((error) => error.includes('exactly one root')));
});

test('skeleton: definition set validates skeleton and socket references', () => {
  const defs = createDefinitionSet();
  defs.skeletons.register(skeleton());
  defs.actors.register(actorDef(assembly()));
  assert.deepEqual(defs.validateReferences(), []);

  const missingSkeleton = actorDef({
    ...assembly(),
    skeletonId: 'missing_skeleton',
  }, 'missing_skeleton_enemy');
  defs.actors.register(missingSkeleton);
  const missingSocket = actorDef({
    ...assembly(),
    parts: [part({ socketId: 'missing_socket' })],
  }, 'missing_socket_enemy');
  defs.actors.register(missingSocket);
  const errors = defs.validateReferences();
  assert.ok(errors.some((error) => error.includes("references missing skeleton 'missing_skeleton'") || error.includes("missing_skeleton")));
  assert.ok(errors.some((error) => error.includes("references missing socket 'missing_socket'")));
});

test('skeleton: static resolver composes nested offsets and rotations without mutation', () => {
  const sourceSkeleton = skeleton();
  const sourceAssembly = assembly();
  const skeletonBefore = copy(sourceSkeleton);
  const assemblyBefore = copy(sourceAssembly);
  const resolved = resolveEnemyAssemblyPose(sourceAssembly, sourceSkeleton);

  const attached = resolved.parts.find((item) => item.id === 'attached')!;
  closeVec(attached.offset, { x: 1, y: 3, z: 1 });
  assert.ok(Math.abs((attached.rotationYDeg ?? 0) - 180) < 1e-9);
  assert.equal(attached.socketId, undefined, 'resolved pose cannot be applied twice');
  assert.deepEqual(resolveEnemyAssemblyPose(resolved, sourceSkeleton), resolved);
  const legacy = resolved.parts.find((item) => item.id === 'legacy')!;
  assert.deepEqual(legacy.offset, { x: 9, y: 8, z: 7 });
  assert.deepEqual(sourceSkeleton, skeletonBefore);
  assert.deepEqual(sourceAssembly, assemblyBefore);
  assert.notEqual(resolved.parts[0].offset, sourceAssembly.parts[0].offset);
});

test('skeleton: joint overrides compose through descendants without mutating rest data', () => {
  const sourceSkeleton = skeleton();
  const sourceAssembly = assembly();
  const skeletonBefore = copy(sourceSkeleton);
  const assemblyBefore = copy(sourceAssembly);
  const resolved = resolveEnemyAssemblyPose(sourceAssembly, sourceSkeleton, {
    joints: {
      spine: { offset: { x: 1, y: 0, z: 0 }, rotationYDeg: 90 },
    },
  });
  const attached = resolved.parts.find((item) => item.id === 'attached')!;
  closeVec(attached.offset, { x: -1, y: 0, z: 1 });
  assert.ok(Math.abs((attached.rotationYDeg ?? 0) - 270) < 1e-9);
  assert.deepEqual(sourceSkeleton, skeletonBefore);
  assert.deepEqual(sourceAssembly, assemblyBefore);
});

test('skeleton: resolver rejects missing sockets and skeleton mismatches', () => {
  const missingSocket = assembly();
  missingSocket.parts[1].socketId = 'not_a_socket';
  assert.throws(() => resolveEnemyAssemblyPose(missingSocket, skeleton()), /missing socket/);

  const wrongSkeleton = skeleton();
  wrongSkeleton.id = 'other_skeleton';
  assert.throws(() => resolveEnemyAssemblyPose(assembly(), wrongSkeleton), /not 'other_skeleton'/);
});
