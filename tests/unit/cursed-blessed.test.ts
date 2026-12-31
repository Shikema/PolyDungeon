// tests/unit/cursed-blessed.test.ts
// Explicit curse/blessing rules and the separate manual-test content range.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { damageEvent, statusApplyEvent } from '../../engine/core/events.js';
import { commitStatusTimers } from '../../engine/core/combat.js';
import { damageDealtMultiplier, damageTakenMultiplier } from '../../engine/core/status.js';
import type { Actor } from '../../engine/sim/actor.js';
import type { StatusResult } from '../../engine/core/results.js';
import { createWorldSession, goToWorldScene, type WorldSession } from '../../game/world.js';
import { summonDebugActor } from '../../game/debug-content.js';
import { worldSessionFromJSON, worldSessionToJSON } from '../../game/persistence.js';
import { MANUAL_DEBUG_ACTOR_BUTTONS, MANUAL_ENEMY_DEF_IDS, MANUAL_SUMMON_DEF_IDS } from '../../game/content/manual.js';
import { FIELD_SUMMONS } from '../../game/content/field.js';
import { placedEnemyCatalog } from './placed-enemy-catalog.js';

function manualSession(): WorldSession {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, 'manual');
  session.player.pos = { x: -18, y: -10 };
  return session;
}

function enemy(session: WorldSession, id = 'manual_guard_0'): Actor {
  const actor = session.world.actors.get(id);
  assert.ok(actor, `missing actor ${id}`);
  return actor;
}

function apply(session: WorldSession, sourceId: string, targetId: string, statusId: string) {
  return session.pipe.resolveEvent(session.world, statusApplyEvent({ sourceId, targetId, statusId })) as StatusResult;
}

function hit(session: WorldSession, sourceId: string, targetId: string, damageType: 'physical' | 'pure' = 'physical', amount = 10) {
  return session.pipe.resolveEvent(session.world, damageEvent({ sourceId, targetId, damageType, amount }));
}

function close(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
}

test('cursed/blessed: selected multipliers, 10s duration and refresh-only policy are content', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  const cursed = session.defs.statuses.get('cursed');
  const blessed = session.defs.statuses.get('blessed');
  assert.deepEqual(cursed.modifiers, { damageDealtMult: 0.8, damageTakenMult: 1.3 });
  assert.deepEqual(blessed.modifiers, { damageDealtMult: 1.2, damageTakenMult: 0.8 });
  assert.equal(cursed.durationMs, 10_000);
  assert.equal(blessed.durationMs, 10_000);
  assert.equal(cursed.stacking, 'refresh');
  assert.equal(blessed.stacking, 'refresh');
  assert.equal(cursed.factionTarget, 'opposing');
  assert.equal(blessed.factionTarget, 'allied');
});

test('cursed: outgoing ×0.8 and incoming ×1.3 use the ordinary combat path', () => {
  const session = manualSession();
  const guard = enemy(session);
  assert.equal(apply(session, 'player', guard.id, 'cursed').applied, true);
  assert.equal(damageDealtMultiplier(guard), 0.8);
  assert.equal(damageTakenMultiplier(guard), 1.3);

  const incoming = hit(session, 'player', guard.id);
  assert.equal(incoming.kind, 'damage');
  close(incoming.dealt, 13); // 10 × 1.3; player has no outgoing modifier

  const outgoing = hit(session, guard.id, 'player');
  assert.equal(outgoing.kind, 'damage');
  close(outgoing.dealt, 8); // 10 × 0.8; player has no incoming modifier
});

test('blessed: outgoing ×1.2 and incoming ×0.8 use the ordinary combat path', () => {
  const session = manualSession();
  const guard = enemy(session);
  assert.equal(apply(session, 'player', 'player', 'blessed').applied, true);
  assert.equal(damageDealtMultiplier(session.player), 1.2);
  assert.equal(damageTakenMultiplier(session.player), 0.8);

  const outgoing = hit(session, 'player', guard.id);
  assert.equal(outgoing.kind, 'damage');
  close(outgoing.dealt, 12);

  const incoming = hit(session, guard.id, 'player');
  assert.equal(incoming.kind, 'damage');
  close(incoming.dealt, 8);
});

test('cursed/blessed: faction and actor-source validation reject invalid explicit events only', () => {
  const session = manualSession();
  const guard = enemy(session);
  assert.equal(apply(session, 'player', 'player', 'cursed').applied, false, 'curse cannot target its own faction');
  assert.equal(apply(session, 'player', guard.id, 'blessed').applied, false, 'blessing cannot target the opposing faction');
  assert.equal(apply(session, guard.id, guard.id, 'blessed').applied, true, 'allied blessing is valid');
  assert.equal(apply(session, 'debug', 'player', 'cursed').applied, false, 'pseudo-source cannot curse');
  assert.equal(apply(session, 'debug', 'player', 'chilled').applied, true, 'other explicit statuses keep their existing source behavior');
  assert.equal(session.player.components.statuses?.some((status) => status.statusId === 'cursed'), false);
});

test('cursed/blessed: repeated application refreshes duration without adding stacks', () => {
  const session = manualSession();
  const guard = enemy(session);
  apply(session, 'player', guard.id, 'cursed');
  apply(session, 'player', 'player', 'blessed');
  const cursed = guard.components.statuses!.find((status) => status.statusId === 'cursed')!;
  const blessed = session.player.components.statuses!.find((status) => status.statusId === 'blessed')!;
  cursed.remainingMs = 4000;
  blessed.remainingMs = 4000;
  apply(session, 'player', guard.id, 'cursed');
  apply(session, 'player', 'player', 'blessed');
  assert.equal(cursed.stacks, 1);
  assert.equal(blessed.stacks, 1);
  assert.equal(cursed.remainingMs, 10_000);
  assert.equal(blessed.remainingMs, 10_000);
  assert.equal(damageDealtMultiplier(guard), 0.8);
  assert.equal(damageDealtMultiplier(session.player), 1.2);

  commitStatusTimers(guard, 10_000);
  commitStatusTimers(session.player, 10_000);
  assert.equal(damageDealtMultiplier(guard), 1);
  assert.equal(damageTakenMultiplier(guard), 1);
  assert.equal(damageDealtMultiplier(session.player), 1);
  assert.equal(damageTakenMultiplier(session.player), 1);
});

test('cursed/blessed: pure damage retains its exemption even with both modifiers present', () => {
  const session = manualSession();
  const guard = enemy(session);
  apply(session, 'player', guard.id, 'cursed');
  apply(session, guard.id, 'player', 'cursed');
  const pure = hit(session, guard.id, 'player', 'pure');
  assert.equal(pure.kind, 'damage');
  close(pure.dealt, 10);
  const ordinary = hit(session, guard.id, 'player');
  assert.equal(ordinary.kind, 'damage');
  close(ordinary.dealt, 10.4); // 10 × 0.8 outgoing × 1.3 incoming
});

test('cursed/blessed: summoned actors are valid explicit sources with their own team', () => {
  const session = manualSession();
  const summoned = summonDebugActor(session, 'adjutant');
  assert.equal(summoned.ok, true);
  const summon = session.world.actors.get(summoned.id!);
  assert.ok(summon);
  assert.equal(summon.kind, 'minion');
  assert.equal(session.world.summons?.byId.has(summon.id), true);
  assert.equal(apply(session, summon.id, 'player', 'cursed').applied, true);
  const guard = enemy(session);
  assert.equal(apply(session, summon.id, guard.id, 'blessed').applied, true);
  assert.equal(apply(session, summon.id, 'player', 'blessed').applied, false);
});

test('manual range: every existing enemy and summon has an instance/debug button', () => {
  const session = manualSession();
  const manual = session.scenes.get('manual')!;
  const placed = new Set(manual.targets.map((actor) => actor.defId));
  for (const defId of MANUAL_ENEMY_DEF_IDS) assert.ok(placed.has(defId), `missing placed enemy ${defId}`);
  const buttons = new Set(MANUAL_DEBUG_ACTOR_BUTTONS.map((button) => button.defId));
  for (const defId of [...MANUAL_ENEMY_DEF_IDS, ...MANUAL_SUMMON_DEF_IDS]) {
    assert.ok(buttons.has(defId), `missing debug button ${defId}`);
  }
  assert.deepEqual(new Set(MANUAL_SUMMON_DEF_IDS), new Set(FIELD_SUMMONS.map((def) => def.id)));
  assert.equal(manual.def.zones?.filter((zone) => zone.kind === 'status').length, 2);
  assert.equal(manual.def.zones?.some((zone) => zone.id === 'manual_frozen'), false, 'direct environmental stun zone is removed');
  assert.ok(manual.def.zones?.some((zone) => zone.kind === 'damage'));
  assert.ok(manual.def.zones?.some((zone) => zone.kind === 'safe'));
  assert.equal(manual.def.obstacles?.length, 2);
  assert.equal(manual.field, undefined, 'regular manual scene does not invent boss AI');

  session.player.pos = { x: -18, y: -10 };
  for (const button of MANUAL_DEBUG_ACTOR_BUTTONS) {
    const result = summonDebugActor(session, button.defId);
    assert.equal(result.ok, true, `${button.label}: ${result.reason ?? 'failed'}`);
    assert.ok(session.world.actors.has(result.id!), `${button.label} is in the live world`);
    assert.ok(session.targets.some((actor) => actor.id === result.id), `${button.label} is an attack/HUD target`);
  }
});

test('manual range: summoned actors and statuses survive a full session snapshot', () => {
  const session = manualSession();
  const summoned = summonDebugActor(session, 'adjutant');
  assert.equal(summoned.ok, true);
  apply(session, summoned.id!, 'player', 'cursed');
  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  assert.equal(restored.currentSceneId, 'manual');
  assert.ok(restored.targets.some((actor) => actor.id === summoned.id));
  assert.equal(restored.world.summons?.byId.has(summoned.id!), true);
  assert.equal(restored.player.components.statuses?.find((status) => status.statusId === 'cursed')?.remainingMs, 10_000);
});

test('persistence: version-1 saves without the additive manual scene still load', () => {
  const session = createWorldSession(undefined, { chunks: false });
  const snapshot = JSON.parse(worldSessionToJSON(session)) as { scenes: Record<string, unknown> };
  delete snapshot.scenes.manual;
  const restored = worldSessionFromJSON(JSON.stringify(snapshot));
  assert.equal(restored.currentSceneId, 'hub');
  const manual = restored.scenes.get('manual');
  assert.ok(manual);
  assert.equal(manual.targets.length, 0, 'the fresh additive scene has no ordinary enemy placements');
  goToWorldScene(restored, 'manual');
  const summoned = summonDebugActor(restored, 'training_dummy');
  assert.equal(summoned.ok, true);
  assert.ok(restored.world.actors.has(summoned.id!), 'the debug roster can spawn AI-test actors');
});
