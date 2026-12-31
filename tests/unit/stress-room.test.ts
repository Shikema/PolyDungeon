import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMapSession, stepMapSession, type MapSession } from '../../game/map-session.js';
import { createStressRoom } from '../../game/map-stress.js';
import { mapSessionToJSON } from '../../game/map-persistence.js';
import { mapSessionView } from '../../game/map-view.js';
import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import {
  STRESS_ABILITY_ID,
  STRESS_PROJECTILE_ID,
} from '../../game/content/stress.js';
import { createPerformanceMonitor } from '../../game/performance.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function step(session: MapSession, count = 1): void {
  for (let i = 0; i < count; i += 1) stepMapSession(session, idle);
}

test('stress room: the default room has 1000 canonical full-AI enemies and no normal-session mutation', () => {
  const normal = createMapSession();
  const normalActorCount = normal.world.actors.size;
  const session = createStressRoom();

  assert.equal(session.world.actors.size, 1001, '1000 enemies plus the canonical player');
  assert.equal(session.targets.length, 1000);
  assert.equal(session.aiControllers.size, 1000);
  assert.equal(session.stress?.actorIds.length, 1000);
  assert.equal(session.content.zones.length, 0, 'stress room does not reuse encounter zones');
  for (const actor of session.targets) {
    assert.equal(actor.defId, 'debug_stress_enemy');
    assert.equal(session.map.actors.get(actor.id), actor, 'the same actor is registered in MapRuntime');
    assert.equal(actor.components.ai?.controllerId, actor.id);
    assert.equal(session.aiControllers.get(actor.id)?.aiProfile, 'full');
  }
  assert.equal(normal.world.actors.size, normalActorCount);
  assert.equal(normal.targets.length, 0, 'creating a stress room does not summon into the normal map');
  assert.equal(normal.defs.actors.has('debug_stress_enemy'), false);
  assert.equal(normal.defs.abilities.has('debug_stress_bolt'), false);
  assert.equal(normal.defs.abilities.has('slash'), true);
  assert.equal(normal.defs.abilities.has('arc_bolt'), true, 'normal melee/ranged abilities remain intact');
});

test('stress room: full AI and projectile abilities run through fixed steps with debug cadence', () => {
  const session = createStressRoom({ count: 3, fireEveryMs: 1000 });
  step(session);
  assert.equal(session.stress?.shotsFired, 3);
  assert.equal(session.stress?.rejectedShots, 0);
  assert.equal(session.world.projectiles?.length, 3);
  assert.ok(session.world.projectiles?.every((projectile) =>
    projectile.defId === STRESS_PROJECTILE_ID && projectile.abilityId === STRESS_ABILITY_ID));
  assert.ok([...session.aiControllers.values()].every((controller) => controller.aiProfile === 'full'));
  assert.equal(session.player.alive, true, 'the debug player remains available for a long load probe');

  const firstBurst = session.stress!.shotsFired;
  step(session, 10);
  assert.equal(session.stress?.shotsFired, firstBurst, 'cooldown prevents an unintended every-tick burst');
  step(session, 70);
  assert.ok(session.stress!.shotsFired > firstBurst, 'the same canonical cooldown eventually permits another burst');
  assert.ok(session.world.timeMs >= FIXED_STEP_MS * 80);
});

test('stress room: zero debug cadence is explicit and does not introduce a hidden projectile cap', () => {
  const session = createStressRoom({ count: 2, fireEveryMs: 0 });
  step(session);
  assert.equal(session.stress?.shotsFired, 2);
  step(session);
  assert.equal(session.stress?.shotsFired, 4, 'zero cadence requests a shot on every fixed step');
});

test('stress room: debug snapshots cannot overwrite a normal v2 save', () => {
  const session = createStressRoom({ count: 1 });
  assert.throws(() => mapSessionToJSON(session), /debug stress room/);
  assert.doesNotThrow(() => mapSessionToJSON(createMapSession()), 'normal v2 serialization remains available');
});

test('stress room: view exposes the debug room without changing canonical actor ownership', () => {
  const session = createStressRoom({ count: 2 });
  step(session);
  const view = mapSessionView(session);
  assert.ok(view.hud.lines.some(([key, value]) => key === 'Map' && value === 'DEBUG STRESS ROOM'));
  assert.ok(view.hud.lines.some(([key]) => key === 'Stress'));
  assert.equal(view.actors.length, 3);
  assert.equal(view.projectiles?.length, session.world.projectiles?.length);
  assert.equal(session.map.actors.get(session.player.id), session.player);
});

test('performance monitor: rolling FPS and simulation/render timings are measured separately', () => {
  const monitor = createPerformanceMonitor(2);
  const counts = { actors: 4, enemies: 3, projectiles: 2, aiControllers: 3, stress: true };
  monitor.record({ frameMs: 0, simulationMs: 99, viewMs: 99, renderMs: 99, steps: 99 });
  assert.equal(monitor.snapshot(counts).samples, 0, 'the first rAF timestamp is not a sample');
  monitor.record({ frameMs: 10, simulationMs: 2, viewMs: 1, renderMs: 3, steps: 1 });
  monitor.record({ frameMs: 20, simulationMs: 4, viewMs: 2, renderMs: 5, steps: 2 });
  const sample = monitor.snapshot(counts);
  assert.equal(sample.samples, 2);
  assert.equal(sample.steps, 3);
  assert.ok(Math.abs(sample.fps - 1000 / 15) < 1e-9);
  assert.equal(sample.simulationMs, 3);
  assert.equal(sample.viewMs, 1.5);
  assert.equal(sample.renderMs, 4);
  assert.equal(sample.simulationMsPerStep, 2);
  assert.equal(sample.projectiles, 2);
  monitor.record({ frameMs: 30, simulationMs: 6, viewMs: 3, renderMs: 7, steps: 3 });
  assert.equal(monitor.snapshot(counts).samples, 2, 'the ring buffer is bounded');
  assert.equal(monitor.snapshot(counts).frameMs, 25);
  monitor.reset();
  assert.equal(monitor.snapshot(counts).samples, 0);
});
