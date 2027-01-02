import { test } from 'node:test';
import assert from 'node:assert/strict';

import { damageEvent } from '../../engine/core/events.js';
import type { MapSession } from '../../game/map-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import {
  chooseRoomReward,
  chooseRunDoor,
  createReleaseRunSession,
  createRunSession,
  syncRoomReward,
} from '../../game/run-session.js';

function defeatEnemies(session: MapSession): void {
  for (const actor of [...session.world.actors.values()]) {
    if (actor.team === 'enemy' && actor.alive && actor.hp > 0) {
      session.pipe.resolveEvent(session.world, damageEvent({
        sourceId: 'room-reward-test', targetId: actor.id, damageType: 'pure', amount: actor.hp + 1,
      }));
    }
  }
}

function clearAndSync(session: MapSession) {
  defeatEnemies(session);
  return syncRoomReward(session);
}

test('ordinary release clear creates deterministic offers from approved skills without consuming RNG or inventory', () => {
  const first = createReleaseRunSession(42);
  const second = createReleaseRunSession(42);
  const worldState = first.world.rng.getState();
  const layoutState = first.run!.rngState;
  const firstReward = clearAndSync(first);
  const secondReward = clearAndSync(second);

  assert.equal(firstReward?.status, 'pending');
  assert.equal(firstReward?.offers.length, 2, 'only the two approved catalog entries are offered');
  assert.equal(new Set(firstReward?.offers.map((offer) => offer.skillId)).size, 2);
  assert.deepEqual(firstReward, secondReward);
  assert.equal(first.world.rng.getState(), worldState);
  assert.equal(first.run!.rngState, layoutState);
  assert.equal(first.player.components.skillset, undefined, 'offers do not implicitly acquire skills');
  assert.equal(syncRoomReward(first), firstReward, 'generation is idempotent for the current room');

  const blocked = chooseRunDoor(first, 'right');
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason ?? '', /reward/);
  assert.equal(first.run?.currentRoomId, firstReward?.roomId);

  const testSession = createRunSession(42);
  defeatEnemies(testSession);
  assert.equal(syncRoomReward(testSession), undefined, 'test-mode rooms keep their old door behavior');
  assert.equal(chooseRunDoor(testSession, 'right').ok, true);
});

test('choosing one offer acquires exactly one level and cannot be claimed twice', () => {
  // Seed 5 routes the first release transition directly into a mob room.
  const session = createReleaseRunSession(5);
  const reward = clearAndSync(session)!;
  const offer = reward.offers[0];
  assert.ok(offer);
  const result = chooseRoomReward(session, offer.catalogId);
  assert.equal(result.ok, true);
  assert.equal(result.skillId, offer.skillId);
  assert.equal(result.level, offer.level);
  assert.equal(session.player.components.skillset?.skills[offer.skillId]?.level, offer.level);
  assert.equal(reward.status, 'claimed');
  assert.equal(chooseRoomReward(session, offer.catalogId).ok, false);
  assert.equal(syncRoomReward(session)?.status, 'claimed', 'a claimed room never rolls another reward');
  assert.equal(chooseRunDoor(session, 'right').ok, true);
  assert.equal(session.run?.roomReward, undefined, 'the unloaded room reward does not leak into the next room');
  assert.equal(session.run?.currentPresetId, 'mob');
  defeatEnemies(session);
  const nextReward = syncRoomReward(session);
  assert.equal(nextReward?.status, 'pending', 'a later ordinary mob room gets its own reward');
  assert.notEqual(nextReward?.roomId, reward.roomId);
  assert.equal(nextReward?.offers.length, 2);
});

test('a pending reward cannot be claimed while a new enemy is alive', () => {
  const session = createReleaseRunSession(42);
  const reward = clearAndSync(session)!;
  const offer = reward.offers[0];
  assert.ok(offer);
  const enemy = [...session.world.actors.values()].find((actor) => actor.team === 'enemy')!;
  enemy.alive = true;
  enemy.hp = 1;

  const result = chooseRoomReward(session, offer.catalogId);
  assert.equal(result.ok, false);
  assert.match(result.reason ?? '', /enemies are alive/);
  assert.equal(reward.status, 'pending');
  assert.equal(session.player.components.skillset, undefined);
  assert.equal(chooseRunDoor(session, 'right').ok, false);

  enemy.alive = false;
  enemy.hp = 0;
  assert.equal(chooseRoomReward(session, offer.catalogId).ok, true, 'clearing the reinforcement allows the pending choice');
});

test('pending and claimed rewards survive v2 save/load with the same choices and inventory', () => {
  const session = createReleaseRunSession(42);
  const pending = clearAndSync(session)!;
  const restoredPending = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(restoredPending.run?.roomReward, pending);
  const offer = pending.offers[0];
  assert.ok(offer);
  assert.equal(chooseRoomReward(restoredPending, offer.catalogId).ok, true);
  assert.equal(session.player.components.skillset, undefined, 'restoring does not mutate the source session');

  const claimed = mapSessionFromJSON(mapSessionToJSON(restoredPending));
  assert.equal(claimed.run?.roomReward?.status, 'claimed');
  assert.equal(claimed.player.components.skillset?.skills[offer.skillId]?.level, offer.level);
  assert.equal(syncRoomReward(claimed)?.status, 'claimed');
  assert.equal(chooseRoomReward(claimed, offer.catalogId).ok, false);
  assert.equal(chooseRunDoor(claimed, 'right').ok, true);
});

test('merchant and special rooms do not acquire the ordinary-room reward', () => {
  for (const preset of ['merchant', 'boss', 'elite', 'combined']) {
    const session = createReleaseRunSession(42);
    session.run!.currentPresetId = preset;
    defeatEnemies(session);
    assert.equal(syncRoomReward(session), undefined, preset);
    assert.equal(session.run?.roomReward, undefined, preset);
    assert.equal(chooseRunDoor(session, 'right').ok, true, preset);
  }
});

test('an empty eligible pool resolves instead of soft-locking the room doors', () => {
  const session = createReleaseRunSession(42);
  defeatEnemies(session);
  const skills = Object.fromEntries(session.defs.abilityCatalog.all().map((entry) => [
    entry.skillId,
    { level: session.defs.skills.get(entry.skillId).maxLevel, origin: 'acquired' as const, depth: 0 },
  ]));
  session.player.components.skillset = { skills, triggerCooldowns: {}, synergyCrafts: 0 };
  const reward = syncRoomReward(session);
  assert.equal(reward?.status, 'claimed');
  assert.deepEqual(reward?.offers, []);
  assert.equal(chooseRunDoor(session, 'right').ok, true);
});

test('a stale saved offer cannot grant a different level after inventory changes', () => {
  const session = createReleaseRunSession(42);
  const reward = clearAndSync(session)!;
  const offer = reward.offers[0];
  assert.ok(offer);
  session.player.components.skillset = {
    skills: { [offer.skillId]: { level: 1, origin: 'acquired', depth: 0 } },
    triggerCooldowns: {},
    synergyCrafts: 0,
  };
  const result = chooseRoomReward(session, offer.catalogId);
  assert.equal(result.ok, false);
  assert.match(result.reason ?? '', /stale|eligible/);
  assert.equal(reward.status, 'pending');
  assert.equal(session.player.components.skillset.skills[offer.skillId]?.level, 1);
});
