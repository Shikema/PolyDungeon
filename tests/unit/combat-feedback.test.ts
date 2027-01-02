import { test } from 'node:test';
import assert from 'node:assert/strict';

import { damageEvent } from '../../engine/core/events.js';
import { isAlive } from '../../engine/sim/actor.js';
import { createReleaseRunSession } from '../../game/run-session.js';
import { mapSessionView } from '../../game/map-view.js';
import { enterMapArena, leaveMapArena } from '../../game/map-session.js';
import { clearCombatFeedback, combatFeedbackViews } from '../../game/combat-feedback.js';

function livingEnemy(session: ReturnType<typeof createReleaseRunSession>) {
  const enemy = [...session.world.actors.values()].find((actor) => actor.team === 'enemy' && isAlive(actor));
  assert.ok(enemy, 'release room has a living enemy');
  return enemy;
}

test('combat feedback observes applied hits without changing preview or combat state', () => {
  const session = createReleaseRunSession(42);
  const enemy = livingEnemy(session);
  const event = damageEvent({
    sourceId: session.player.id,
    targetId: enemy.id,
    damageType: 'physical',
    amount: 1,
    abilityId: 'slash',
  });
  const hp = enemy.hp;
  session.pipe.preview(event, session.world);
  assert.equal(mapSessionView(session).combatFeedback, undefined, 'preview is not an applied hit');
  assert.equal(enemy.hp, hp);

  const result = session.pipe.resolveEvent(session.world, event);
  assert.equal(result.kind, 'damage');
  assert.equal(enemy.hp, hp - 1);
  const feedback = mapSessionView(session).combatFeedback;
  assert.equal(feedback?.length, 1);
  assert.equal(feedback[0].eventKind, 'damage');
  assert.equal(feedback[0].sourceId, session.player.id);
  assert.equal(feedback[0].targetId, enemy.id);
  assert.equal(feedback[0].abilityId, 'slash');
  assert.equal(feedback[0].abilityKind, 'melee');
  assert.equal(feedback[0].lethal, false);
  assert.equal(feedback[0].sourceX, session.player.pos.x);
  assert.equal(feedback[0].x, enemy.pos.x);

  const snapshot = mapSessionView(session).combatFeedback![0];
  snapshot.progress = 0.5;
  assert.equal(mapSessionView(session).combatFeedback![0].progress, 0, 'each render gets a fresh snapshot');
});

test('lethal feedback retains source and ability attribution after the body disappears', () => {
  const session = createReleaseRunSession(42);
  const enemy = livingEnemy(session);
  session.player.hp = 1;
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId: enemy.id,
    targetId: session.player.id,
    damageType: 'magical',
    amount: 999,
    abilityId: 'adjutant_hit',
  }));
  assert.equal(isAlive(session.player), false);
  const feedback = mapSessionView(session).combatFeedback?.at(-1);
  assert.ok(feedback);
  assert.equal(feedback.lethal, true);
  assert.equal(feedback.sourceId, enemy.id);
  assert.equal(feedback.targetId, session.player.id);
  assert.equal(feedback.abilityId, 'adjutant_hit');
  assert.equal(feedback.x, session.player.pos.x);
  assert.equal(feedback.sourceX, enemy.pos.x);
});

test('feedback is bounded, expires, and can be cleared on a scene reset', () => {
  const session = createReleaseRunSession(42);
  const enemy = livingEnemy(session);
  session.player.maxHp = 10000;
  session.player.hp = 10000;
  for (let index = 0; index < 20; index += 1) {
    session.pipe.resolveEvent(session.world, damageEvent({
      sourceId: enemy.id,
      targetId: session.player.id,
      damageType: 'physical',
      amount: 1,
      abilityId: 'slash',
    }));
  }
  assert.equal(combatFeedbackViews(session).length, 16);
  session.world.timeMs += 651;
  assert.deepEqual(combatFeedbackViews(session), []);
  session.world.timeMs -= 651;
  assert.equal(combatFeedbackViews(session).length, 16);
  clearCombatFeedback(session);
  assert.deepEqual(combatFeedbackViews(session), []);
});

test('arena hits use the same observer and scene transitions clear stale feedback', () => {
  const session = createReleaseRunSession(42);
  const mapEnemy = livingEnemy(session);
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId: session.player.id, targetId: mapEnemy.id, damageType: 'physical', amount: 1,
  }));
  assert.equal(combatFeedbackViews(session).length, 1);

  enterMapArena(session, 'boss');
  assert.deepEqual(combatFeedbackViews(session), [], 'entering a scene clears the previous scene');
  const boss = session.targets.find((actor) => actor.kind === 'boss' && isAlive(actor));
  assert.ok(boss);
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId: session.player.id, targetId: boss.id, damageType: 'physical', amount: 1,
  }));
  assert.equal(combatFeedbackViews(session).length, 1);
  assert.equal(combatFeedbackViews(session)[0].targetId, boss.id);

  leaveMapArena(session);
  assert.deepEqual(combatFeedbackViews(session), [], 'leaving the arena clears its transient hits');
});
