// Live MapRuntime/session integration regressions. These use the replacement map
// directly; no legacy scene or WorldSession adapter is involved.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { moveActor, resolveMove } from '../../engine/sim/collision.js';
import { requestMapDodge } from '../../engine/sim/map.js';
import { activeAttacks } from '../../engine/sim/boss.js';
import { createMapSession, stepMapSession, teleportMapSession, type CanonicalMapActor } from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

test('map session: explicit movement keeps World and MapRuntime on the same canonical body', () => {
  const session = createMapSession();
  assert.equal('map' in session.world, false, 'World does not acquire a hidden map attachment');
  teleportMapSession(session, { x: -5, y: 5 });
  const before = { ...session.player.pos };
  const resolved = moveActor(session.world, session.player, { x: -4, y: 5 }, { map: session.map });
  assert.deepEqual(resolved, { x: -4, y: 5 });
  assert.equal(session.map.actors.get('player'), session.player);
  assert.equal(session.world.actors.get('player'), session.player);
  assert.deepEqual(session.player.pos, { ...resolved, z: 0 });
  assert.notDeepEqual(session.player.pos, before);
});

test('map session: rejected map movement never falls back to a second world move', () => {
  const session = createMapSession();
  teleportMapSession(session, { x: -5, y: 5 });
  assert.equal(requestMapDodge(session.map, 'player', { x: 1, y: 0 }).accepted, true);
  const duringDodge = { ...session.player.pos };
  const pureResolved = resolveMove(session.world, session.player, { x: -3, y: 5 }, { map: session.map });
  assert.deepEqual(pureResolved, { x: duringDodge.x, y: duringDodge.y },
    'pure resolveMove honors explicit map dodge ownership');
  assert.deepEqual(session.player.pos, duringDodge, 'pure resolveMove does not commit movement');
  const dodgeResult = moveActor(session.world, session.player, { x: -3, y: 5 }, { map: session.map });
  assert.deepEqual(dodgeResult, { x: duringDodge.x, y: duringDodge.y });
  assert.deepEqual(session.player.pos, duringDodge);

  const body = session.map.actors.get('player')!;
  delete body.dodge;
  body.alive = false;
  const deadResult = moveActor(session.world, session.player, { x: -3, y: 5 }, { map: session.map });
  assert.deepEqual(deadResult, { x: duringDodge.x, y: duringDodge.y });
  assert.deepEqual(session.player.pos, duringDodge);
});

test('map session: a large full-AI boss respawns from water without casting below the map', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'warden');
  assert.equal(summoned.ok, true);
  const boss = session.world.actors.get(summoned.id!) as CanonicalMapActor;
  assert.equal(boss.kind, 'boss');
  assert.ok(boss.radius > 1, 'the regression requires a body larger than one authored cell');

  // Start with no last-safe point: the old single-cell check could not find one
  // for this radius even though the surrounding chunk floor is continuous.
  boss.pos = { x: 8, y: 8, z: 0 };
  boss.grounded = true;
  boss.lastSafe = null;
  boss.pos = { x: 1, y: 1, z: 0 };
  boss.grounded = false;
  delete boss.groundSegmentId;
  teleportMapSession(session, { x: -70, y: -70 });

  let impacted = false;
  let castBelowMap = false;
  for (let i = 0; i < 240; i += 1) {
    stepMapSession(session, idle);
    if (boss.hp < boss.maxHp) impacted = true;
    const casting = [...session.aiControllers.values()].some((controller) =>
      controller.bossId === boss.id && activeAttacks(controller).length > 0);
    if (impacted && casting && boss.pos.z < -1e-6) castBelowMap = true;
  }
  assert.equal(impacted, true, 'canonical water damage still applies');
  assert.equal(castBelowMap, false, 'the boss cannot keep casting after falling below the floor');
  assert.equal(boss.alive, true);
  assert.equal(boss.grounded, true);
  assert.ok(boss.pos.z >= 0);
  const ground = boss.groundSegmentId ? session.map.segments.get(boss.groundSegmentId) : undefined;
  assert.equal(ground?.kind, 'floor');
});

test('map session: walking into authored water damages and respawns on safe floor', () => {
  const session = createMapSession();
  teleportMapSession(session, { x: -0.6, y: 0.5 });
  let impacted = false;
  for (let i = 0; i < 120; i += 1) {
    stepMapSession(session, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
    if (session.player.hp < 100) {
      impacted = true;
      break;
    }
  }
  assert.equal(impacted, true, 'the authored water pit applies damage through the live session');
  assert.equal(session.player.hp, 93);
  const body = session.map.actors.get('player')!;
  assert.equal(body, session.player);
  assert.equal(body.grounded, true);
  const ground = body.groundSegmentId ? session.map.segments.get(body.groundSegmentId) : undefined;
  assert.equal(ground?.kind, 'floor', 'respawn does not leave the player on the pit lip');
  assert.deepEqual(session.player.pos, { x: -25, y: 19, z: 0 });

  const hp = session.player.hp;
  const position = { ...session.player.pos };
  for (let i = 0; i < 30; i += 1) stepMapSession(session, idle);
  assert.equal(session.player.hp, hp, 'safe respawn does not repeatedly damage a stationary player');
  assert.deepEqual(session.player.pos, position);
});
