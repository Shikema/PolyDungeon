// Enemy readability and animation view contracts. No renderer or combat mutation required.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createActor } from '../../engine/sim/actor.js';
import { createMapSession } from '../../game/map-session.js';
import { enemyPresentation, visibleEnemyAbilityCues } from '../../game/enemy-presentation.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { mapSessionView } from '../../game/map-view.js';
import { createField, stepField } from '../../game/field.js';
import { fieldView } from '../../game/field-view.js';
import { BOSS_COURT } from '../../game/content/field.js';
import {
  enemyWholeActorMotion,
  proceduralAssemblyMotion,
} from '../../game/procedural-animation.js';
import type { EnemyPartDef } from '../../engine/core/assembly.js';

function presentationFor(defId: string, session = createMapSession()) {
  const def = session.defs.actors.get(defId);
  const actor = createActor({ id: `presentation_${defId}`, def });
  return { actor, def, session, presentation: enemyPresentation(actor, def, session.defs)! };
}

test('enemy presentation: every enemy definition has deterministic cues and motion', () => {
  const session = createMapSession();
  const enemies = session.defs.actors.all().filter((def) => def.team === 'enemy');
  assert.ok(enemies.length > 80, 'the inventory includes mobs, bosses, elites and summons');
  for (const def of enemies) {
    const actor = createActor({ id: `inventory_${def.id}`, def });
    const first = enemyPresentation(actor, def, session.defs);
    const second = enemyPresentation(actor, def, session.defs);
    assert.ok(first && first.abilities.length > 0, def.id);
    assert.deepEqual(first, second, def.id);
    assert.ok(Number.isFinite(first.motion.speed), def.id);
    assert.ok(first.abilities.every((cue) => cue.animationId.length > 0), def.id);
  }
  assert.equal(enemyPresentation(session.player, session.defs.actors.get(session.player.defId), session.defs), undefined);
});

test('enemy presentation: ability shape and color communicate distinct kits', () => {
  const session = createMapSession();
  const expected = new Map([
    ['unlock_war_berserk_mob', 'melee'],
    ['unlock_rog_ranger_mob', 'control'],
    ['unlock_rog_archer_mob', 'projectile'],
    ['unlock_mag_light_mob_2', 'support'],
    ['unlock_rog_tamer_mob', 'summon'],
    ['unlock_dem_arch_mob_2', 'area'],
  ] as const);
  for (const [defId, kind] of expected) {
    const { presentation } = presentationFor(defId, session);
    assert.equal(presentation.abilities[0].kind, kind, defId);
    assert.ok(presentation.abilities[0].color > 0, defId);
  }
});

test('enemy presentation: summons and ground effects retain their own behavior cues', () => {
  const session = createMapSession();
  const expected = new Map([
    ['adjutant', 'melee'],
    ['acid_pool', 'area'],
    ['lava_pool', 'area'],
    ['spike_trap', 'control'],
    ['frost_totem', 'control'],
  ] as const);
  for (const [defId, kind] of expected) {
    const { presentation } = presentationFor(defId, session);
    assert.equal(presentation.abilities[0].kind, kind, defId);
  }
});

test('enemy presentation: active boss beat wins and motion is normalized', () => {
  const session = createMapSession();
  const def = session.defs.actors.get('warden');
  const actor = createActor({ id: 'presentation_warden', def });
  actor.vel = { x: 3, y: 4 };
  const presentation = enemyPresentation(actor, def, session.defs, {
    patternIds: null,
    activePatternId: 'slam',
    activeAbilityId: 'slam_mid_hit',
    activeStageIndex: 1,
  })!;
  assert.equal(presentation.abilities[0].id, 'slam');
  assert.equal(presentation.abilities[0].abilityId, 'slam_mid_hit');
  assert.equal(presentation.motion.speed, 5);
  assert.deepEqual(presentation.motion.direction, { x: 0.6, y: 0.8 });
  const visible = visibleEnemyAbilityCues(presentation.abilities, {
    activePatternId: 'slam', activeAbilityId: 'slam_mid_hit', limit: 4,
  });
  assert.equal(visible.length, 4);
  assert.equal(visible[0].id, 'slam');
  assert.ok(visible.every((cue) => presentation.abilities.some((candidate) => candidate.id === cue.id)));
  assert.equal(presentation.activeCue?.id, 'slam');

  const idle = enemyPresentation(actor, def, session.defs, { patternIds: null })!;
  assert.equal(idle.activeCue, undefined, 'an idle kit is not a permanent cast');
  const compactIdle = visibleEnemyAbilityCues(idle.abilities, { limit: 4 });
  assert.equal(compactIdle.length, 4);
  const smallKit = visibleEnemyAbilityCues(idle.abilities.slice(0, 2), { activeCueId: idle.abilities[1].id });
  assert.equal(smallKit[0].id, idle.abilities[1].id, 'active cue is foremost even below the compact limit');
});

test('enemy presentation: repeated physical categories retain distinguishable element colors', () => {
  const session = createMapSession();
  const def = session.defs.actors.get('trial_biped');
  const actor = createActor({ id: 'presentation_biped', def });
  const presentation = enemyPresentation(actor, def, session.defs, { patternIds: null })!;
  const colors = new Set(presentation.abilities.map((cue) => cue.color));
  assert.equal(colors.size, presentation.abilities.length);
  assert.ok(presentation.abilities.some((cue) => cue.patternId === 'cleave'));
  assert.ok(presentation.abilities.some((cue) => cue.patternId === 'quake'));
  assert.ok(presentation.abilities.some((cue) => cue.patternId === 'cross'));
});

test('enemy view: ground effects keep a floor marker with cues and motion', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'acid_pool');
  assert.equal(summoned.ok, true);
  const view = mapSessionView(session);
  assert.equal(view.actors.some((actor) => actor.id === summoned.id), false);
  const marker = view.groundMarkers?.find((actor) => actor.id === summoned.id);
  assert.equal(marker?.groundZone, true);
  assert.equal(marker?.abilityCues?.[0].kind, 'area');
  assert.ok(marker?.motion);
  assert.ok(view.zones.some((zone) => zone.color === 'status-burn'));
});

test('enemy view: pattern AI exposes a real cast without changing combat state', () => {
  const session = createField({ includeTestSites: false });
  session.ctl.parallelThreats = false;
  session.ctl.forceNextPattern = 'cleave';
  session.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  const hp = session.boss.hp;
  stepField(session, [{ actorId: 'player', moveX: 0, moveY: 0 }]);
  const view = fieldView(session);
  const boss = view.actors.find((actor) => actor.id === session.boss.id);
  assert.equal(boss?.patternCast?.patternId, 'cleave');
  assert.equal(boss?.patternCast?.stage, 'telegraph');
  assert.equal(boss?.abilityCues?.[0].id, 'cleave');
  assert.equal(boss?.activeCueId, 'cleave');
  assert.equal(session.boss.hp, hp, 'view adaptation does not resolve combat');
});

test('enemy animation: idle, cast and reduced-motion poses are pure and bounded', () => {
  const motion = { speed: 2, direction: { x: 1, y: 0 } };
  const neutral = enemyWholeActorMotion(motion, undefined, 0);
  assert.deepEqual(neutral.offset, { x: 0, y: 0, z: 0 });
  const moving = enemyWholeActorMotion(motion, undefined, 250, false, 0.4);
  assert.notDeepEqual(moving, neutral);
  const cast = enemyWholeActorMotion(motion, { animationId: 'arc_bolt_cast', progress: 0.5, stage: 'telegraph' }, 250);
  assert.notEqual(cast.scale.z, 1);
  assert.deepEqual(enemyWholeActorMotion(motion, undefined, 250, true), neutral);

  const parts: EnemyPartDef[] = [{
    id: 'core', shape: 'box', offset: { x: 0, y: 0, z: 0.5 },
    size: { x: 1, y: 1, z: 1 }, color: 0xef4444,
  }];
  const original = structuredClone(parts);
  const animated = proceduralAssemblyMotion(parts, motion, { animationId: 'cleave', progress: 0.5 }, 250);
  assert.notDeepEqual(animated, parts);
  assert.deepEqual(parts, original, 'content/view input is not mutated');
});
