// tests/unit/procedural-animation.test.ts
// Presentation-only procedural joint motion and its view integration.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSkeleton } from '../../engine/core/skeleton.js';
import { BIPED_SKELETON, QUADRUPED_SKELETON } from '../../game/content/skeletons.js';
import { assemblyViewParts } from '../../game/assembly-view.js';
import { proceduralSkeletonPose } from '../../game/procedural-animation.js';
import { createMapSession } from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';

test('procedural animation: idle is neutral and moving biped swings opposite limbs', () => {
  assert.deepEqual(proceduralSkeletonPose(BIPED_SKELETON, { x: 0, y: 0 }, 0), { joints: {} });
  const pose = proceduralSkeletonPose(BIPED_SKELETON, { x: 1, y: 0 }, 250);
  const left = pose.joints.leg_left?.offset;
  const right = pose.joints.leg_right?.offset;
  assert.ok(left && right);
  assert.ok(Math.abs(left.y + right.y) < 1e-9);
  assert.ok(left.z >= 0 && right.z >= 0);
  assert.ok(pose.joints.arm_left?.offset);
  assert.ok(pose.joints.arm_right?.offset);
});

test('procedural animation: quadruped uses diagonal leg pairs', () => {
  const pose = proceduralSkeletonPose(QUADRUPED_SKELETON, { x: 1, y: 0 }, 250);
  const fl = pose.joints.leg_fl?.offset;
  const br = pose.joints.leg_br?.offset;
  const fr = pose.joints.leg_fr?.offset;
  const bl = pose.joints.leg_bl?.offset;
  assert.ok(fl && br && fr && bl);
  assert.deepEqual(fl, br);
  assert.deepEqual(fr, bl);
  assert.notDeepEqual(fl, fr);
  assert.ok(pose.joints.body?.offset);
});

test('procedural animation: flyer and crawler joint families are supported', () => {
  const flyer = createSkeleton({
    id: 'test_flyer', kind: 'flyer', sockets: [],
    joints: [
      { id: 'root', offset: { x: 0, y: 0, z: 0 } },
      { id: 'body', parentId: 'root', offset: { x: 0, y: 0, z: 1 } },
      { id: 'wing_left', parentId: 'body', offset: { x: -1, y: 0, z: 0 } },
      { id: 'wing_right', parentId: 'body', offset: { x: 1, y: 0, z: 0 } },
    ],
  });
  const flyerPose = proceduralSkeletonPose(flyer, { x: 0, y: 0 }, 250);
  assert.ok(flyerPose.joints.body?.offset);
  assert.ok(flyerPose.joints.wing_left?.rotationYDeg);
  assert.equal(
    flyerPose.joints.wing_left?.rotationYDeg ?? 0,
    -(flyerPose.joints.wing_right?.rotationYDeg ?? 0),
  );

  const crawler = createSkeleton({
    id: 'test_crawler', kind: 'crawler', sockets: [],
    joints: [
      { id: 'root', offset: { x: 0, y: 0, z: 0 } },
      { id: 'body', parentId: 'root', offset: { x: 0, y: 0, z: 0.2 } },
      { id: 'segment_0', parentId: 'body', offset: { x: 0, y: 1, z: 0 } },
      { id: 'leg_0', parentId: 'body', offset: { x: 1, y: 0, z: 0 } },
    ],
  });
  const crawlerPose = proceduralSkeletonPose(crawler, { x: 1, y: 0 }, 250);
  assert.ok(crawlerPose.joints.segment_0?.offset);
  assert.ok(crawlerPose.joints.leg_0?.offset);
});

test('procedural animation: view pose changes without changing actor gameplay stats', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'trial_biped');
  assert.equal(summoned.ok, true);
  const actor = session.world.actors.get(summoned.id!)!;
  const idle = assemblyViewParts(actor, session.defs, 0)!;
  actor.vel = { x: 1, y: 0 };
  const moving = assemblyViewParts(actor, session.defs, 250)!;
  assert.notDeepEqual(
    moving.find((part) => part.id === 'leg_left')?.offset,
    idle.find((part) => part.id === 'leg_left')?.offset,
  );
  assert.equal(actor.hp, session.defs.actors.get(actor.defId)!.maxHp);
  assert.ok(actor.speed > 0, 'gameplay pursuit speed is independent of the view pose');
});
