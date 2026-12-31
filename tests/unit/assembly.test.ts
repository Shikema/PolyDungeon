// tests/unit/assembly.test.ts
// Data-only assembly foundation: validation, definition ownership, serialization,
// and view-model propagation. Actor remains gameplay-only; no rig, skeleton, elite AI,
// or external model is involved.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateActorDef, type ActorDef } from '../../engine/core/definitions.js';
import { cloneEnemyAssembly, createEnemyAssembly, validateEnemyAssemblyDef, type EnemyAssemblyDef } from '../../engine/core/assembly.js';
import { createActor } from '../../engine/sim/actor.js';
import { MAP_GUARD } from '../../game/content/map.js';
import { createMapSession } from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { mapSessionView } from '../../game/map-view.js';

function assembly(): EnemyAssemblyDef {
  return {
    id: 'test_sentinel',
    parts: [
      {
        id: 'body', shape: 'box', offset: { x: 0, y: 0, z: 0.5 },
        size: { x: 1, y: 0.8, z: 1 }, color: 0x334155,
      },
      {
        id: 'eye', shape: 'sphere', offset: { x: 0, y: -0.4, z: 0.8 },
        size: { x: 0.25, y: 0.25, z: 0.25 }, color: 0x22d3ee, rotationYDeg: 45,
      },
    ],
  };
}

function enemyDef(): ActorDef {
  return {
    id: 'test_enemy', kind: 'enemy', team: 'enemy', maxHp: 40, radius: 0.6, speed: 0,
    assembly: assembly(),
  };
}

test('assembly: valid primitive data passes actor validation and the pure constructor', () => {
  assert.deepEqual(validateEnemyAssemblyDef(assembly()), []);
  assert.deepEqual(validateActorDef(enemyDef()), []);
  assert.deepEqual(validateActorDef(MAP_GUARD), []);
  const source = assembly();
  const constructed = createEnemyAssembly(source);
  assert.notEqual(constructed, source);
  assert.notEqual(constructed.parts[0], source.parts[0]);
  assert.throws(() => createEnemyAssembly({ ...assembly(), parts: [] }), /parts must be a non-empty array/);
});

test('assembly: malformed parts are rejected with useful paths', () => {
  const value = enemyDef() as unknown as Record<string, any>;
  value.assembly.parts[0].size.x = 0;
  value.assembly.parts[0].color = 0x1000000;
  value.assembly.parts[1].shape = 'imported_model';
  value.assembly.parts[1].id = 'body';
  value.assembly.parts[1].offset.x = Number.NaN;
  const errors = validateActorDef(value);
  assert.ok(errors.some((error) => error.includes('assembly.parts[0].size')));
  assert.ok(errors.some((error) => error.includes('assembly.parts[0].color')));
  assert.ok(errors.some((error) => error.includes('assembly.parts[1].shape')));
  assert.ok(errors.some((error) => error.includes('assembly.parts[1].id must be unique')));
  assert.ok(errors.some((error) => error.includes('assembly.parts[1].offset')));
});

test('assembly: definitions clone and JSON round-trip without adding gameplay state', () => {
  const def = enemyDef();
  const cloned = cloneEnemyAssembly(def.assembly!);
  assert.notEqual(cloned, def.assembly);
  assert.notEqual(cloned.parts[0], def.assembly!.parts[0]);
  assert.notEqual(cloned.parts[0].offset, def.assembly!.parts[0].offset);
  cloned.parts[0].offset.x = 99;
  assert.equal(def.assembly!.parts[0].offset.x, 0, 'view clones do not alias content data');

  const restored = JSON.parse(JSON.stringify(def)) as ActorDef;
  assert.deepEqual(restored.assembly, def.assembly);
  const actor = createActor({ id: 'enemy_1', def });
  assert.deepEqual(actor.components, {}, 'visual assembly is not live gameplay state');
});

test('assembly: actors without a definition keep the legacy view path', () => {
  const actor = createActor({
    id: 'plain', def: { id: 'plain', kind: 'enemy', team: 'enemy', maxHp: 10, radius: 1, speed: 0 },
  });
  assert.deepEqual(actor.components, {});
});

test('assembly: map debug guard is constructed with original parts and exposed to views', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'trial_guard');
  assert.equal(summoned.ok, true);
  const guard = session.world.actors.get(summoned.id!)!;
  assert.equal(guard.hp, 80);
  assert.ok(guard.speed > 0, 'ordinary enemies can pursue the player');
  const guardDef = session.defs.actors.get(guard.defId);
  assert.equal(guardDef.assembly?.parts.length, 6);

  const view = mapSessionView(session);
  const viewGuard = view.actors.find((actor) => actor.id === guard.id)!;
  assert.equal(viewGuard.parts?.length, 6);
  assert.equal(viewGuard.ai, 'basic', 'compact label exposes the live AI profile');
  assert.equal(viewGuard.base, 'trial_guard_sentinel', 'compact label exposes the assembly base');
  assert.deepEqual(new Set(viewGuard.parts?.map((part) => part.shape)), new Set(['box', 'sphere', 'cylinder', 'cone']));
  assert.notEqual(viewGuard.parts, guardDef.assembly!.parts);
  assert.notEqual(viewGuard.parts![0].offset, guardDef.assembly!.parts[0].offset);

  const dummySummon = summonMapDebugActor(session, 'training_dummy');
  assert.equal(dummySummon.ok, true);
  const dummy = mapSessionView(session).actors.find((actor) => actor.id === dummySummon.id)!;
  assert.equal(dummy.parts, undefined, 'unassembled enemies retain their placeholder rendering');
  assert.equal(dummy.ai, 'basic');
  assert.equal(dummy.base, 'training_dummy', 'unassembled actors use their definition as the base');
});
