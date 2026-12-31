import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ActorDef } from '../../engine/core/definitions.js';
import { actorLabelLines, actorStatusMetadata } from '../../game/actor-label.js';

const dummyDef: ActorDef = {
  id: 'training_dummy',
  kind: 'enemy',
  team: 'enemy',
  maxHp: 60,
  radius: 0.6,
  speed: 1.8,
  ai: { profile: 'basic' },
};

const dummy = { id: 'dummy_0', defId: dummyDef.id, kind: 'enemy', hp: 17, maxHp: 60 };

test('actor label: four compact lines use live id, HP, AI and base', () => {
  const metadata = actorStatusMetadata(dummy, dummyDef);
  assert.deepEqual(metadata, {
    name: 'DUMMY 1', hp: 17, maxHp: 60, ai: 'basic', base: 'training_dummy',
  });
  assert.deepEqual(actorLabelLines({ id: dummy.id, ...metadata }), [
    'dummy_0', 'hp: 17 / 60', 'AI: basic', 'base: training_dummy',
  ]);
});

test('actor label: live controller profile and skeleton base win over definition defaults', () => {
  const skeletonDef: ActorDef = {
    ...dummyDef,
    assembly: {
      id: 'test_assembly',
      skeletonId: 'skeleton base',
      parts: [{
        id: 'core', shape: 'box', offset: { x: 0, y: 0, z: 0 },
        size: { x: 1, y: 1, z: 1 }, color: 0xffffff,
      }],
    },
  };
  const metadata = actorStatusMetadata(dummy, skeletonDef, 'full');
  assert.equal(metadata?.ai, 'full');
  assert.equal(metadata?.base, 'skeleton base');
  assert.deepEqual(actorLabelLines({ id: dummy.id, ...metadata }), [
    'dummy_0', 'hp: 17 / 60', 'AI: full', 'base: skeleton base',
  ]);
});

test('actor label: incomplete or ineligible metadata does not invent text', () => {
  assert.equal(actorLabelLines({ id: 'dummy_0' }), undefined);
  assert.equal(actorStatusMetadata({ ...dummy, kind: 'player' }, dummyDef), undefined);
  assert.equal(actorStatusMetadata({ ...dummy, kind: 'minion' }, dummyDef), undefined);
});
