import { test } from 'node:test';
import assert from 'node:assert/strict';

import { damageEvent } from '../../engine/core/events.js';
import { isAlive } from '../../engine/sim/actor.js';
import { createReleaseRunSession } from '../../game/run-session.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { ensureMapSessionDeathLog } from '../../game/death-log.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';

function lethalSession() {
  const session = createReleaseRunSession(42);
  applyHeroClassToSession(session, 'mage');
  const progression = session.player.components.heroProgression!;
  progression.level = 4;
  progression.xp = 20;
  const source = [...session.world.actors.values()].find((actor) => actor.team === 'enemy' && isAlive(actor));
  assert.ok(source, 'release room has a living damage source');
  session.player.hp = 1;
  return { session, source };
}

test('death log captures hero level/XP and the exact lethal damage attribution', () => {
  const { session, source } = lethalSession();
  session.player.pos = { x: 7, y: -3 };
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId: source.id,
    targetId: 'player',
    damageType: 'magical',
    element: 'fire',
    amount: 999,
    abilityId: 'adjutant_hit',
  }));

  const entry = session.run?.deathLog;
  assert.ok(entry);
  assert.equal(entry.heroClass, 'mage');
  assert.equal(entry.level, 4);
  assert.equal(entry.xp, 20);
  assert.equal(entry.cause, 'damage');
  assert.equal(entry.sourceId, source.id);
  assert.equal(entry.sourceName, source.defId);
  assert.equal(entry.abilityId, 'adjutant_hit');
  assert.equal(entry.damageType, 'magical');
  assert.equal(entry.element, 'fire');
  assert.equal(entry.isExecution, false);
  assert.deepEqual(entry.position, { x: 7, y: -3 });
  assert.equal(session.flags.playerDead, true);
});

test('death log survives a v2 save/load round trip', () => {
  const { session, source } = lethalSession();
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId: source.id,
    targetId: 'player',
    damageType: 'physical',
    amount: 999,
    abilityId: 'slash',
  }));
  const before = session.run?.deathLog;
  assert.ok(before);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(restored.run?.deathLog, before);
  assert.equal(restored.flags.playerDead, true);
  assert.equal(ensureMapSessionDeathLog(restored), restored.run?.deathLog);
});

test('direct map death still gets a fallback log instead of a blank death menu', () => {
  const session = createReleaseRunSession(42);
  applyHeroClassToSession(session, 'warrior');
  session.player.hp = 0;
  session.player.alive = false;
  const entry = ensureMapSessionDeathLog(session);
  assert.ok(entry);
  assert.equal(entry.cause, 'unknown');
  assert.equal(entry.sourceId, 'unknown');
  assert.equal(entry.level, 1);
  assert.equal(session.flags.playerDead, true);
});
