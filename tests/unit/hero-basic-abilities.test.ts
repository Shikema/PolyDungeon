import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createActor, type Actor } from '../../engine/sim/actor.js';
import { requestAutoCast } from '../../engine/sim/abilities.js';
import {
  addCanonicalMapActor,
  createMapSession,
  registerMapTarget,
  stepMapSession,
  type MapSession,
} from '../../game/map-session.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { HERO_BASIC_ABILITIES } from '../../game/content/hero-basic-abilities.js';
import type { HeroClassId } from '../../engine/core/hero_abilities.js';

function heroWithTarget(classId: HeroClassId, targetX = 1.5): { session: MapSession; target: Actor } {
  const session = createMapSession();
  applyHeroClassToSession(session, classId);
  session.player.pos = { x: 0, y: 0 };
  const def = {
    id: `${classId}_test_target`, kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 200, radius: 0.5, speed: 0,
  };
  session.defs.actors.register(def);
  const target = createActor({ id: `${classId}_target`, def, pos: { x: targetX, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, target);
  registerMapTarget(session, target);
  return { session, target };
}

test('all four broad classes use their own live automatic basic ability', () => {
  const expected: Array<[HeroClassId, string, number]> = [
    ['warrior', 'war_basic_cleave', 30],
    ['rogue', 'rog_basic_dual_slash', 28],
    ['demonologist', 'dem_basic_demon_claw', 24],
  ];
  for (const [classId, abilityId, damage] of expected) {
    const { session, target } = heroWithTarget(classId);
    stepMapSession(session, []);
    assert.equal(target.hp, 200 - damage, classId);
    assert.equal(session.player.components.heroAbilities?.lastActivation?.abilityId, abilityId, classId);
    assert.ok((session.player.components.abilities?.cooldowns?.[abilityId] ?? 0) > 0, classId);
  }

  const { session, target } = heroWithTarget('mage', 5);
  stepMapSession(session, []);
  assert.equal(target.hp, 200, 'the mage attack travels as a projectile instead of hitting instantly');
  assert.equal(session.world.projectiles?.length, 1);
  assert.equal(session.player.components.heroAbilities?.lastActivation?.abilityId, 'mag_basic_arcane_bolt');
});

test('warrior cleave hits the front arc and knocks back, while rogue resolves two hits', () => {
  const { session, target } = heroWithTarget('warrior');
  const behindDef = { id: 'behind_test_target', kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 200, radius: 0.5, speed: 0 };
  session.defs.actors.register(behindDef);
  const behind = createActor({ id: 'behind-target', def: behindDef, pos: { x: -1.5, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, behind);
  registerMapTarget(session, behind);
  requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'war_basic_cleave', targetId: target.id,
  });
  assert.equal(target.hp, 170);
  assert.equal(behind.hp, 200, 'an enemy behind the hero is outside the front arc');
  assert.ok((session.world.knockbacks?.length ?? 0) > 0);

  const rogue = heroWithTarget('rogue');
  stepMapSession(rogue.session, []);
  assert.equal(rogue.target.hp, 172, 'two 14-damage direct hits resolve through the combat pipeline');
});

test('a hero cannot use another class basic attack through the actor allow-list', () => {
  const { session, target } = heroWithTarget('warrior');
  const result = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'rog_basic_dual_slash', targetId: target.id,
  });
  assert.equal(result.accepted, false);
  assert.match(result.reason ?? '', /another hero class/);
  assert.equal(target.hp, 200);
  assert.ok(HERO_BASIC_ABILITIES.every((ability) => ability.autoCast === true));
});
