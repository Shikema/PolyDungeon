import { test } from 'node:test';
import assert from 'node:assert/strict';

import { damageEvent } from '../../engine/core/events.js';
import { createActor } from '../../engine/sim/actor.js';
import {
  addCanonicalMapActor,
  createMapSession,
  registerMapTarget,
} from '../../game/map-session.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import {
  createHeroMetaProfile,
  isHeroKitUnlocked,
  normalizeHeroMetaProfile,
  saveHeroMetaProfile,
  loadHeroMetaProfile,
} from '../../game/content/hero-classes.js';
import {
  SUBCLASS_UNLOCK_ACTOR_DEFS,
  SUBCLASS_UNLOCK_REQUIREMENTS,
  validateSubclassUnlockContent,
} from '../../game/content/subclass-unlocks.js';
import {
  createEmptyHeroUnlockTracker,
  createHeroUnlockTracker,
  recordSubclassKill,
  subclassUnlockAchievementId,
} from '../../game/hero-unlocks.js';
import { chooseRoomReward, chooseRunDoor, createReleaseRunSession, syncRoomReward } from '../../game/run-session.js';
import { createRNG } from '../../engine/core/rng.js';
import { releaseRoomActorSpecs, roomPresetById } from '../../game/content/rooms.js';

test('unlock content has three uniquely named mobs and one boss for every subclass', () => {
  assert.equal(SUBCLASS_UNLOCK_REQUIREMENTS.length, 16);
  assert.equal(SUBCLASS_UNLOCK_ACTOR_DEFS.length, 64);
  assert.deepEqual(validateSubclassUnlockContent(), []);
  assert.equal(new Set(SUBCLASS_UNLOCK_REQUIREMENTS.map((item) => item.subclassId)).size, 16);
  assert.equal(new Set(SUBCLASS_UNLOCK_ACTOR_DEFS.map((item) => item.id)).size, 64);
  for (const requirement of SUBCLASS_UNLOCK_REQUIREMENTS) {
    assert.equal(requirement.requiredKills, 2);
    assert.equal(requirement.mobs.length, 3);
    assert.equal(new Set(requirement.mobs.map((mob) => mob.name)).size, 3);
    for (const mob of requirement.mobs) {
      assert.ok(SUBCLASS_UNLOCK_ACTOR_DEFS.some((actor) => actor.id === mob.defId && actor.name === mob.name));
      assert.equal(mob.abilityIds.length, 1);
    }
    assert.ok(SUBCLASS_UNLOCK_ACTOR_DEFS.some((actor) => actor.id === requirement.boss.defId && actor.name === requirement.boss.name));
    assert.equal(requirement.boss.abilityIds.length, 3);
    assert.equal(requirement.mobDefId, requirement.mobs[0].defId);
    assert.equal(requirement.mobName, requirement.mobs[0].name);
  }
});

test('release encounters route every subclass mob and named boss', () => {
  for (const [index, requirement] of SUBCLASS_UNLOCK_REQUIREMENTS.entries()) {
    const roomNumber = index + 1;
    const mobs = releaseRoomActorSpecs(roomPresetById('mob'), createRNG(roomNumber), roomNumber);
    const bosses = releaseRoomActorSpecs(roomPresetById('boss'), createRNG(roomNumber), roomNumber);
    for (const mob of requirement.mobs) {
      assert.ok(mobs.some((spec) => spec.defId === mob.defId), `${requirement.subclassId}:${mob.defId}`);
    }
    assert.ok(bosses.some((spec) => spec.defId === requirement.bossDefId), requirement.subclassId);
  }
});

test('authored mob and named boss kills fill one persistent subclass counter', () => {
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS[0];
  const profile = createHeroMetaProfile();
  const mob = recordSubclassKill(profile, requirement.mobDefId);
  assert.equal(mob.kills, 1);
  assert.equal(mob.newlyUnlocked, false);
  assert.equal(mob.changed, true);
  assert.equal(profile.subclassKills[requirement.subclassId], undefined, 'input profile is not mutated');
  assert.equal(isHeroKitUnlocked(mob.profile, requirement.subclassId), false);

  const boss = recordSubclassKill(mob.profile, requirement.bossDefId);
  assert.equal(boss.kills, 2);
  assert.equal(boss.newlyUnlocked, true);
  assert.equal(isHeroKitUnlocked(boss.profile, requirement.subclassId), true);
  assert.ok(boss.profile.achievements.includes(subclassUnlockAchievementId(requirement.subclassId)));

  const extra = recordSubclassKill(boss.profile, requirement.mobDefId);
  assert.equal(extra.kills, 2);
  assert.equal(extra.changed, false);
  assert.equal(recordSubclassKill(extra.profile, 'training_dummy').changed, false);
});

test('every mob and named boss maps to its subclass kill counter', () => {
  for (const requirement of SUBCLASS_UNLOCK_REQUIREMENTS) {
    for (const enemy of [...requirement.mobs, requirement.boss]) {
      const result = recordSubclassKill(createHeroMetaProfile(), enemy.defId);
      assert.equal(result.changed, true, enemy.defId);
      assert.equal(result.requirement?.subclassId, requirement.subclassId, enemy.defId);
      assert.equal(result.kills, 1, enemy.defId);
    }
  }
});

test('profile normalization migrates old saves and repairs completed counters', () => {
  const old = normalizeHeroMetaProfile({ version: 1, achievements: ['old'], unlockedSubclassIds: ['war_guard'] });
  assert.deepEqual(old.subclassKills, {});
  assert.deepEqual(old.unlockedSubclassIds, ['war_guard']);

  const completed = normalizeHeroMetaProfile({
    version: 1,
    achievements: [],
    unlockedSubclassIds: [],
    subclassKills: { war_berserk: 2, not_a_kit: 99, rog_assassin: -2 },
  });
  assert.equal(completed.subclassKills.war_berserk, 2);
  assert.equal(completed.subclassKills.not_a_kit, undefined);
  assert.equal(completed.subclassKills.rog_assassin, undefined);
  assert.ok(completed.unlockedSubclassIds.includes('war_berserk'));
});

test('tracker persists counters and unlocks through the independent profile storage', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  const tracker = createHeroUnlockTracker(createHeroMetaProfile(), (profile) => saveHeroMetaProfile(profile, storage));
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS[1];
  tracker.recordKill(requirement.mobDefId);
  tracker.recordKill(requirement.bossDefId);
  const restored = loadHeroMetaProfile(storage);
  assert.equal(restored.subclassKills[requirement.subclassId], 2);
  assert.equal(isHeroKitUnlocked(restored, requirement.subclassId), true);
});

test('map combat reports each player-side unlock kill only once', () => {
  const tracker = createEmptyHeroUnlockTracker();
  const session = createMapSession(undefined, 42, { heroUnlocks: tracker });
  applyHeroClassToSession(session, 'warrior');
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS[0];
  const spawn = (defId: string, id: string) => {
    const def = session.defs.actors.get(defId);
    const actor = createActor({ id, def, pos: { x: 2, y: 2 } });
    addCanonicalMapActor(session.main.world, session.main.map, actor);
    registerMapTarget(session, actor);
    return actor;
  };
  const kill = (actor: ReturnType<typeof createActor>, sourceId = 'player') => {
    session.pipe.resolveEvent(session.world, damageEvent({
      sourceId, targetId: actor.id, damageType: 'pure', amount: actor.hp + 1,
    }));
  };

  const mob = spawn(requirement.mobDefId, 'unlock-mob-test');
  kill(mob);
  kill(mob);
  assert.equal(tracker.profile.subclassKills[requirement.subclassId], 1);
  assert.equal(isHeroKitUnlocked(tracker.profile, requirement.subclassId), false);

  const boss = spawn(requirement.bossDefId, 'unlock-boss-test');
  kill(boss);
  assert.equal(tracker.profile.subclassKills[requirement.subclassId], 2);
  assert.equal(isHeroKitUnlocked(tracker.profile, requirement.subclassId), true);

  const other = SUBCLASS_UNLOCK_REQUIREMENTS[1];
  const environmental = spawn(other.mobDefId, 'environmental-unlock-test');
  kill(environmental, 'environment');
  assert.equal(tracker.profile.subclassKills[other.subclassId], undefined);
});

test('a dead player cannot grant unlock progress through a delayed player-side hit', () => {
  const tracker = createEmptyHeroUnlockTracker();
  const session = createMapSession(undefined, 43, { heroUnlocks: tracker });
  applyHeroClassToSession(session, 'warrior');
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS[2];
  const def = session.defs.actors.get(requirement.mobDefId);
  const target = createActor({ id: 'dead-player-unlock-target', def, pos: { x: 2, y: 2 } });
  addCanonicalMapActor(session.main.world, session.main.map, target);
  registerMapTarget(session, target);
  session.player.hp = 0;
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId: session.player.id, targetId: target.id, damageType: 'pure', amount: target.hp + 1,
  }));
  assert.equal(target.alive, false);
  assert.equal(tracker.profile.subclassKills[requirement.subclassId], undefined);
});

test('room transitions retain the same persistent unlock tracker', () => {
  const tracker = createEmptyHeroUnlockTracker();
  const session = createReleaseRunSession({ seed: 42, heroUnlocks: tracker });
  applyHeroClassToSession(session, 'warrior');
  for (const actor of [...session.world.actors.values()]) {
    if (actor.team === 'enemy' && actor.alive) {
      session.pipe.resolveEvent(session.world, damageEvent({
        sourceId: 'test', targetId: actor.id, damageType: 'pure', amount: actor.hp + 1,
      }));
    }
  }
  const reward = syncRoomReward(session);
  assert.equal(reward?.status, 'pending');
  const offer = reward?.offers[0];
  assert.ok(offer);
  assert.equal(chooseRoomReward(session, offer.catalogId).ok, true);
  assert.equal(chooseRunDoor(session, 'right').ok, true);
  assert.equal(session.heroUnlocks, tracker);
});
