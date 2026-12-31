// tests/unit/skeleton-content.test.ts
// Content/view integration for serializable biped, quadruped, flyer and crawler examples.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateActorDef } from '../../engine/core/definitions.js';
import { validateSkeletonDef } from '../../engine/core/skeleton.js';
import { createActor } from '../../engine/sim/actor.js';
import { assemblyViewParts } from '../../game/assembly-view.js';
import {
  BIPED_SKELETON,
  CRAWLER_SKELETON,
  FLYER_SKELETON,
  QUADRUPED_SKELETON,
  WORLD_BIPED,
  WORLD_CRAWLER,
  WORLD_FLYER,
  WORLD_QUADRUPED,
  WORLD_SKELETONS,
} from '../../game/content/skeletons.js';
import { createMapSession } from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { mapSessionView } from '../../game/map-view.js';

function closeVec(actual: { x: number; y: number; z: number }, expected: { x: number; y: number; z: number }): void {
  assert.ok(Math.abs(actual.x - expected.x) < 1e-9, `x: ${actual.x} != ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) < 1e-9, `y: ${actual.y} != ${expected.y}`);
  assert.ok(Math.abs(actual.z - expected.z) < 1e-9, `z: ${actual.z} != ${expected.z}`);
}

test('skeleton content: all four categories have valid definitions and references', () => {
  for (const skeleton of [BIPED_SKELETON, QUADRUPED_SKELETON, FLYER_SKELETON, CRAWLER_SKELETON]) {
    assert.deepEqual(validateSkeletonDef(skeleton), []);
  }
  for (const actor of [WORLD_BIPED, WORLD_QUADRUPED, WORLD_FLYER, WORLD_CRAWLER]) {
    assert.deepEqual(validateActorDef(actor), []);
  }
  assert.equal(WORLD_SKELETONS.length, 4);

  const session = createMapSession();
  assert.deepEqual(session.defs.validateReferences(), []);
  assert.equal(session.defs.skeletons.size(), 4);
});

test('skeleton content: map view resolves summoned attachments without mutating content', () => {
  const session = createMapSession();
  const guardSummon = summonMapDebugActor(session, 'trial_guard');
  const bipedSummon = summonMapDebugActor(session, 'trial_biped');
  const quadrupedSummon = summonMapDebugActor(session, 'trial_quadruped');
  assert.equal(guardSummon.ok, true);
  assert.equal(bipedSummon.ok, true);
  assert.equal(quadrupedSummon.ok, true);
  const view = mapSessionView(session);
  const legacy = view.actors.find((actor) => actor.id === guardSummon.id)!;
  const quadruped = view.actors.find((actor) => actor.id === quadrupedSummon.id)!;
  const biped = view.actors.find((actor) => actor.id === bipedSummon.id)!;

  assert.equal(legacy.parts?.length, 6, 'guard keeps its original assembly');
  assert.equal(biped.parts?.length, 8);
  assert.equal(quadruped.parts?.length, 8);
  assert.ok(biped.parts?.every((part) => part.socketId === undefined));
  assert.ok(quadruped.parts?.every((part) => part.socketId === undefined));

  closeVec(biped.parts!.find((part) => part.id === 'core')!.offset, { x: 0, y: 0, z: 0.55 });
  closeVec(biped.parts!.find((part) => part.id === 'head')!.offset, { x: 0, y: 0, z: 1.25 });
  closeVec(biped.parts!.find((part) => part.id === 'leg_left')!.offset, { x: -0.28, y: 0, z: 0.35 });
  closeVec(quadruped.parts!.find((part) => part.id === 'body')!.offset, { x: 0, y: 0, z: 0.55 });
  closeVec(quadruped.parts!.find((part) => part.id === 'head')!.offset, { x: 0, y: -0.65, z: 0.8 });
  closeVec(quadruped.parts!.find((part) => part.id === 'shell')!.offset, { x: 0, y: 0, z: 1 });

  const bipedActor = session.world.actors.get(bipedSummon.id!)!;
  const quadrupedActor = session.world.actors.get(quadrupedSummon.id!)!;
  assert.equal(bipedActor.defId, 'trial_biped');
  assert.equal(quadrupedActor.defId, 'trial_quadruped');
  assert.equal(bipedActor.hp, session.defs.actors.get('trial_biped').maxHp);
  assert.equal(quadrupedActor.hp, session.defs.actors.get('trial_quadruped').maxHp);
  assert.ok(bipedActor.speed > 0);
  assert.ok(quadrupedActor.speed > 0);

  const bipedDefinition = session.defs.actors.get('trial_biped').assembly!;
  assert.ok(bipedDefinition.parts.every((part) => part.socketId !== undefined), 'view resolution does not mutate content');
});

test('skeleton content: flyer and crawler examples resolve without changing gameplay data', () => {
  const session = createMapSession();
  const flyerDef = session.defs.actors.get(WORLD_FLYER.id)!;
  const crawlerDef = session.defs.actors.get(WORLD_CRAWLER.id)!;
  const flyer = createActor({ id: 'flyer_preview', def: flyerDef });
  const crawler = createActor({ id: 'crawler_preview', def: crawlerDef });

  const flyerParts = assemblyViewParts(flyer, session.defs, 0)!;
  const crawlerParts = assemblyViewParts(crawler, session.defs, 0)!;
  assert.equal(flyerParts.length, 5);
  assert.equal(crawlerParts.length, 8);
  assert.ok(flyerParts.every((part) => part.socketId === undefined));
  assert.ok(crawlerParts.every((part) => part.socketId === undefined));
  assert.ok(flyerDef.assembly!.parts.every((part) => part.socketId !== undefined));
  assert.ok(crawlerDef.assembly!.parts.every((part) => part.socketId !== undefined));
  assert.deepEqual(JSON.parse(JSON.stringify(WORLD_FLYER)), WORLD_FLYER);
  assert.deepEqual(JSON.parse(JSON.stringify(WORLD_CRAWLER)), WORLD_CRAWLER);

  const movingFlyerParts = assemblyViewParts(flyer, session.defs, 250)!;
  const movingCrawlerParts = assemblyViewParts(crawler, session.defs, 250)!;
  assert.notEqual(
    movingFlyerParts.find((part) => part.id === 'wing_left')?.rotationYDeg,
    flyerParts.find((part) => part.id === 'wing_left')?.rotationYDeg,
  );
  assert.notDeepEqual(
    movingCrawlerParts.find((part) => part.id === 'segment_0')?.offset,
    crawlerParts.find((part) => part.id === 'segment_0')?.offset,
  );

  const originalWingOffset = flyerDef.assembly!.parts.find((part) => part.id === 'wing_left')!.offset.x;
  flyerParts.find((part) => part.id === 'wing_left')!.offset.x = 99;
  assert.equal(flyerDef.assembly!.parts.find((part) => part.id === 'wing_left')!.offset.x, originalWingOffset);
  assert.equal(flyer.hp, flyerDef.maxHp);
  assert.equal(crawler.hp, crawlerDef.maxHp);
  assert.ok(flyer.speed > 0);
  assert.ok(crawler.speed > 0);
});
