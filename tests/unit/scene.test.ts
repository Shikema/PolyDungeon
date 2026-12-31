// tests/unit/scene.test.ts
// Executable specification for the multi-scene engine and the replacement map.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { pointInSceneArea, validateSceneCatalog, type SceneCatalog } from '../../engine/core/scene.js';
import {
  createSceneRuntime,
  deserializeSceneRuntime,
  serializeSceneRuntime,
  tickScene,
} from '../../engine/sim/scene.js';
import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import { createWorldSession, goToWorldScene, stepWorldSession, type WorldSession } from '../../game/world.js';
import { worldSessionView } from '../../game/world-view.js';
import { BOSS_SCENE_ID, WORLD_SCENE_CATALOG } from '../../game/content/scenes.js';
import { BOSS_ARENA_SPAWN, BOSS_COURT } from '../../game/content/field.js';
import { statusApplyEvent } from '../../engine/core/events.js';
import { tickSceneZoneEffects } from '../../engine/sim/scene-effects.js';
import { navigationPoint, resolveMove, segmentBlocked } from '../../engine/sim/collision.js';
import { spawnSummons } from '../../engine/sim/summons.js';
import { placedEnemyCatalog } from './placed-enemy-catalog.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function run(s: WorldSession, steps = 1): void {
  for (let i = 0; i < steps; i++) stepWorldSession(s, idle);
}

function tinyCatalog(): SceneCatalog {
  return {
    initialSceneId: 'a',
    scenes: [
      {
        id: 'a',
        label: 'A',
        bounds: { minX: -10, minY: -10, maxX: 10, maxY: 10 },
        spawn: { x: 0, y: 5 },
        zones: [{ id: 'a_zone', label: 'A zone', area: { shape: 'rect', x: 0, y: 0, w: 4, h: 4 }, kind: 'info' }],
        portals: [
          {
            id: 'a_to_b',
            label: 'B',
            area: { shape: 'rect', x: 5, y: 0, w: 2, h: 2 },
            toSceneId: 'b',
            spawn: { x: 0, y: 0 },
          },
        ],
      },
      {
        id: 'b',
        label: 'B',
        bounds: { minX: -10, minY: -10, maxX: 10, maxY: 10 },
        spawn: { x: 0, y: 0 },
        portals: [
          {
            id: 'b_to_a',
            label: 'A',
            area: { shape: 'rect', x: 0, y: 0, w: 2, h: 2 },
            toSceneId: 'a',
            spawn: { x: 5, y: 0 },
          },
        ],
      },
    ],
  };
}

test('scene: catalog validation and area geometry', () => {
  assert.deepEqual(validateSceneCatalog(WORLD_SCENE_CATALOG), []);
  assert.equal(pointInSceneArea({ x: 1, y: 1 }, { shape: 'rect', x: 0, y: 0, w: 4, h: 4 }), true);
  assert.equal(pointInSceneArea({ x: 3, y: 0 }, { shape: 'rect', x: 0, y: 0, w: 4, h: 4 }), false);
  assert.equal(pointInSceneArea({ x: 1, y: 0 }, { shape: 'circle', x: 0, y: 0, radius: 1 }), true);

  const invalid = tinyCatalog();
  invalid.scenes[0].portals![0].toSceneId = 'missing';
  assert.ok(validateSceneCatalog(invalid).some((error) => error.includes('missing scene')));

  const invalidLabels = tinyCatalog();
  invalidLabels.scenes[0].labels = [{ id: 'empty', text: '', pos: { x: 0, y: 0 } }];
  assert.ok(validateSceneCatalog(invalidLabels).some((error) => error.includes('labels[0].text')));
});

test('scene: visual pits validate their depth without becoming gameplay zones', () => {
  const invalid = tinyCatalog();
  invalid.scenes[0].pits = [{
    id: 'bad_pit',
    area: { shape: 'rect', x: 0, y: 0, w: 2, h: 2 },
    depth: 0,
  }];
  assert.ok(validateSceneCatalog(invalid).some((error) => error.includes('pits[0].depth')));
});

test('scene: status zone removal references are validated', () => {
  const invalidShape = tinyCatalog();
  const zone = invalidShape.scenes[0].zones![0];
  zone.kind = 'status';
  zone.statusId = 'chilled';
  zone.removesStatusIds = [''];
  assert.ok(validateSceneCatalog(invalidShape).some((error) => error.includes('removesStatusIds')));

  const missingReference = tinyCatalog();
  missingReference.scenes[0].zones = [{
    id: 'opposition',
    label: 'Opposition',
    area: { shape: 'rect', x: 0, y: 0, w: 4, h: 4 },
    kind: 'status',
    statusId: 'chilled',
    removesStatusIds: ['missing_status'],
  }];
  assert.throws(() => createWorldSession(missingReference), /removes unregistered status 'missing_status'/);
});

test('scene: portals change scene and destination portal cannot bounce instantly', () => {
  const runtime = createSceneRuntime(tinyCatalog());
  const transition = tickScene(runtime, { x: 5, y: 0 });
  assert.equal(transition.transition?.toSceneId, 'b');
  assert.equal(runtime.state.currentSceneId, 'b');
  assert.deepEqual(transition.transition?.spawn, { x: 0, y: 0 });

  // The destination spawn is inside the return portal, but it is consumed on entry.
  assert.equal(tickScene(runtime, { x: 0, y: 0 }).transition, null);
  assert.equal(runtime.state.currentSceneId, 'b');
  tickScene(runtime, { x: 4, y: 4 });
  assert.equal(tickScene(runtime, { x: 0, y: 0 }).transition?.toSceneId, 'a');
});

test('scene: zone enter/exit and runtime snapshot round-trip', () => {
  const runtime = createSceneRuntime(tinyCatalog());
  const entered = tickScene(runtime, { x: 0, y: 0 });
  assert.deepEqual(entered.activeZoneIds, ['a_zone']);
  assert.deepEqual(entered.enteredZoneIds, ['a_zone']);
  assert.deepEqual(tickScene(runtime, { x: 0, y: 0 }).enteredZoneIds, []);
  assert.deepEqual(tickScene(runtime, { x: 8, y: 8 }).exitedZoneIds, ['a_zone']);

  const snapshot = serializeSceneRuntime(runtime);
  const restored = deserializeSceneRuntime(tinyCatalog(), snapshot);
  assert.deepEqual(serializeSceneRuntime(restored), snapshot);
});

test('world: replacement map starts in hub and exposes scene view', () => {
  const session = createWorldSession();
  assert.equal(session.currentSceneId, 'hub');
  assert.equal(session.scenes.size, 6);
  assert.equal(session.targets.length, 0);
  const view = worldSessionView(session);
  assert.equal(view.hud.title, 'POLYDUNGEON');
  assert.ok(view.hud.lines.some(([key, value]) => key === 'Scene' && value === 'Hub'));
  assert.ok(view.hud.lines.some(([key, value]) => key === 'Player HP' && value === '100 / 100'));
  assert.ok(view.zones.some((zone) => zone.color === 'portal'));
  assert.equal(view.actors[0].kind, 'player');
});

test('world: playground view frames scenes and presents retained actors without activating them', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunkRadius: 0 });
  goToWorldScene(session, 'training');
  const instance = session.scenes.get('training')!;
  assert.equal(instance.world.actors.has('training_dummy_0'), false, 'distant actor starts suspended');

  const view = worldSessionView(session);
  assert.deepEqual(view.focusRect, { x: 0, y: 0, w: 44, h: 30 });
  const dummyView = view.actors.find((actor) => actor.id === 'training_dummy_0');
  assert.equal(dummyView?.name, 'DUMMY 1');
  assert.equal(dummyView?.hp, 60);
  assert.equal(dummyView?.maxHp, 60);
  const playerView = view.actors.find((actor) => actor.kind === 'player');
  assert.equal(playerView?.name, undefined, 'player does not receive an enemy nameplate');
  assert.equal(playerView?.hp, undefined);
  assert.equal(playerView?.maxHp, undefined);
  for (const target of session.targets) {
    assert.ok(view.actors.some((actor) => actor.id === target.id), `view includes ${target.id}`);
  }
  assert.equal(instance.world.actors.has('training_dummy_0'), false, 'view does not activate suspended actors');

  goToWorldScene(session, BOSS_SCENE_ID);
  const bossViewState = worldSessionView(session);
  const bossRect = bossViewState.focusRect;
  const bossView = bossViewState.actors.find((actor) => actor.id === 'boss');
  assert.equal(bossView?.name, 'BOSS');
  assert.equal(bossView?.hp, 1600);
  assert.equal(bossView?.maxHp, 1600);
  assert.ok(bossRect, 'dormant boss scene has an explicit camera frame');
  assert.ok(bossRect.x - bossRect.w / 2 <= BOSS_ARENA_SPAWN.x, 'boss entrance is inside the frame');
  assert.ok(
    bossRect.x + bossRect.w / 2 >= BOSS_COURT.center.x + BOSS_COURT.w / 2,
    'boss court is inside the frame',
  );
});

test('world: portal transfers player and preserves scene actor state', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, 'training');
  const dummy = session.targets.find((target) => target.id === 'training_dummy_0')!;
  dummy.hp = 17;

  goToWorldScene(session, 'hub');
  goToWorldScene(session, 'training');
  assert.equal(session.targets.find((target) => target.id === 'training_dummy_0')!.hp, 17);

  session.player.pos = { x: -10, y: 0 };
  // Explicitly return to hub first, then use the real hub portal.
  goToWorldScene(session, 'hub');
  session.player.pos = { x: -10, y: 0 };
  session.runtime.state.portalConsumed = false;
  run(session);
  assert.equal(session.currentSceneId, 'training');
  assert.deepEqual(session.player.pos, { x: -17, y: 10 });
  assert.equal(session.scenes.get('hub')!.world.actors.has('player'), false);
  assert.equal(session.world.actors.has('player'), true);
  run(session);
  assert.equal(session.currentSceneId, 'training', 'destination portal does not bounce');
});

test('world: inactive summon TTL expires on return even when the scene is disarmed', () => {
  for (const { sceneId, chunks } of [
    { sceneId: 'training', chunks: false },
    { sceneId: 'training', chunks: true },
    { sceneId: BOSS_SCENE_ID, chunks: false },
  ] as const) {
    const session = createWorldSession(undefined, chunks ? { chunkRadius: 0 } : { chunks: false });
    goToWorldScene(session, sceneId);
    const scene = session.scenes.get(sceneId)!;
    const ownerId = sceneId === 'training' ? 'training_dummy_0' : 'boss';
    const [id] = spawnSummons(scene.world, scene.defs, scene.pipe, { x: 0, y: 0 }, ownerId, [
      { defId: 'spike_trap', count: 1, radius: 0, jitter: 0, offsets: [{ x: 0, y: 0 }] },
    ]);
    const instance = scene.world.summons!.byId.get(id)!;
    instance.expiresAtMs = scene.world.timeMs + 100;

    goToWorldScene(session, 'hub');
    run(session, 120);
    goToWorldScene(session, sceneId);
    assert.equal(scene.world.summons?.byId.has(id), false, `${sceneId} registry expires while inactive (chunks=${chunks})`);
    assert.equal(scene.world.actors.has(id), false, `${sceneId} actor expires while inactive (chunks=${chunks})`);
    assert.equal(scene.suspendedSummons.has(id), false, `${sceneId} suspended registry is cleaned too`);
    assert.equal(scene.suspendedActors.has(id), false, `${sceneId} suspended actor is cleaned too`);
  }
});

test('world: status zones use the combat pipeline and clear opposing statuses', () => {
  const session = createWorldSession();
  goToWorldScene(session, 'training');
  const has = (statusId: string): boolean =>
    (session.player.components.statuses ?? []).some((status) => status.statusId === statusId && status.remainingMs > 0);
  const apply = (statusId: string): void => {
    session.pipe.resolveEvent(
      session.world,
      statusApplyEvent({ sourceId: 'test', targetId: 'player', statusId }),
    );
  };

  session.player.pos = { x: -7, y: -6 };
  run(session);
  const chilled = session.player.components.statuses?.find((status) => status.statusId === 'chilled');
  assert.ok(chilled);
  assert.equal(chilled.stacks, 1);
  assert.equal(has('burning'), false);

  // Training chill → burn must remove the opposing chill immediately.
  session.player.pos = { x: 7, y: -6 };
  run(session);
  assert.equal(has('chilled'), false, 'training burn clears chilled');
  assert.equal(has('burning'), true, 'training burn applies burning');
  const hpBeforeDot = session.player.hp;
  run(session, 70);
  assert.ok(session.player.hp < hpBeforeDot, 'burning zone ticks DoT through the simulation');

  // Burn → chill is the reverse direction, including immediate re-entry.
  session.player.pos = { x: -7, y: -6 };
  run(session);
  assert.equal(has('burning'), false, 'training chill clears burning');
  assert.equal(has('chilled'), true);

  // Fire thaws a frozen character; the same-element chill zone leaves frozen intact.
  session.player.pos = { x: 0, y: 8 };
  run(session);
  apply('frozen');
  session.player.pos = { x: 7, y: -6 };
  run(session);
  assert.equal(has('frozen'), false, 'training burn clears frozen');
  assert.equal(has('burning'), true);

  session.player.pos = { x: 0, y: 8 };
  run(session);
  apply('frozen');
  session.player.pos = { x: -7, y: -6 };
  run(session);
  assert.equal(has('frozen'), true, 'training chill preserves same-element frozen');
  assert.equal(has('burning'), false);
  assert.equal(has('chilled'), true);
});

test('world: the removed manual frozen pad cannot stun the player', () => {
  const session = createWorldSession();
  goToWorldScene(session, 'manual');
  session.player.pos = { x: 12, y: 14 };
  run(session, 5);
  assert.equal(
    (session.player.components.statuses ?? []).some((status) => status.statusId === 'frozen' && status.remainingMs > 0),
    false,
    'the former environmental stun source is inert',
  );
});

test('world: safe core suppresses danger damage, danger zone still hurts', () => {
  const session = createWorldSession();
  goToWorldScene(session, 'trial');
  session.player.pos = { x: 4, y: 0 };
  const safeHp = session.player.hp;
  run(session, 120);
  assert.equal(session.player.hp, safeHp, 'safe core protects from the overlapping danger circle');

  session.player.pos = { x: 10, y: 0 };
  const before = session.player.hp;
  run(session);
  assert.ok(session.player.hp < before, 'outside the safe core the danger zone deals damage');
});

test('world: auto-attack damages a nearby training dummy', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, 'training');
  const dummy = session.targets.find((target) => target.id === 'training_dummy_1')!;
  const before = dummy.hp;
  session.player.pos = { x: 0, y: 9 };
  run(session);
  assert.equal(dummy.hp, before - 25);
  assert.ok(session.player.components.abilities?.cooldowns.slash, 'world auto-attack uses ability runtime');
  const afterHit = dummy.hp;
  run(session);
  assert.equal(dummy.hp, afterHit, 'cooldown prevents a duplicate automatic hit');
});

test('world: slash cooldown continues across a positioned scene return', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, 'training');
  const dummy = session.targets.find((target) => target.id === 'training_dummy_1')!;
  session.player.pos = { x: 0, y: 9 };
  run(session);
  const afterFirstHit = dummy.hp;
  assert.equal(afterFirstHit, 35);

  goToWorldScene(session, 'hub');
  run(session, 30);
  goToWorldScene(session, 'training');
  // The authored training spawn is outside slash range; explicitly restore the
  // target position so this measures the cooldown rather than target acquisition.
  session.player.pos = { x: 0, y: 9 };
  run(session);
  assert.equal(dummy.hp, afterFirstHit - 25, 'the next hit occurs after the shared cooldown');
});

test('world: fixed-step scene simulation is deterministic', () => {
  const a = createWorldSession();
  const b = createWorldSession();
  for (let i = 0; i < 30; i++) {
    const command = [{ actorId: 'player', moveX: i % 2 === 0 ? 1 : 0, moveY: 0 }];
    stepWorldSession(a, command);
    stepWorldSession(b, command);
  }
  assert.deepEqual(serializeSceneRuntime(a.runtime), serializeSceneRuntime(b.runtime));
  assert.deepEqual(a.player.pos, b.player.pos);
  assert.equal(a.world.timeMs, b.world.timeMs);
  assert.ok(Math.abs(a.world.timeMs - 30 * FIXED_STEP_MS) < 1e-6);
});

test('world: legacy boss arena is a labelled portal scene with the original boss session', () => {
  const session = createWorldSession();
  const hub = session.catalog.scenes.find((scene) => scene.id === 'hub')!;
  assert.ok(hub.portals?.some((portal) => portal.toSceneId === BOSS_SCENE_ID));

  session.player.hp = 73;
  goToWorldScene(session, BOSS_SCENE_ID);
  const bossScene = session.scenes.get(BOSS_SCENE_ID)!;
  assert.ok(bossScene.field);
  assert.equal(session.currentSceneId, BOSS_SCENE_ID);
  assert.equal(session.player.hp, 73, 'player HP survives the portal');
  assert.equal(session.player.pos.x, BOSS_ARENA_SPAWN.x);
  assert.equal(bossScene.field!.world.actors.get('player'), session.player, 'no duplicate player actor');
  assert.equal(session.targets.length, 1);
  assert.equal(session.targets[0].kind, 'boss');
  assert.equal(bossScene.field!.fight.armed, false, 'boss starts dormant outside the court');

  const view = worldSessionView(session);
  assert.ok(view.labels?.some((label) => label.text.includes('BOSS COURT')));
  assert.ok(view.zones.some((zone) => zone.color === 'portal'));

  goToWorldScene(session, 'hub');
  assert.equal(session.player.hp, 73, 'player HP survives the return portal');
});

test('world: legacy boss arena arms, telegraphs and leashes through the scene loop', () => {
  const session = createWorldSession();
  goToWorldScene(session, BOSS_SCENE_ID);
  const field = session.scenes.get(BOSS_SCENE_ID)!.field!;
  session.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  stepWorldSession(session, idle);
  assert.equal(field.fight.armed, true, 'entering the old court arms the fight');

  for (let i = 0; i < 60; i++) stepWorldSession(session, idle);
  assert.ok(field.ctl.attack !== null, 'the original boss AI starts a telegraph');

  session.player.pos = { x: 0, y: 8 };
  stepWorldSession(session, idle);
  assert.equal(field.fight.armed, false, 'leaving the court disengages the fight');
  assert.equal(field.ctl.attack, null);
  assert.equal(field.boss.hp, field.boss.maxHp, 'leash restores the original boss');
});

test('world: boss pits are dark depth-styled views with no collision or damage side effects', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, BOSS_SCENE_ID);
  const bossScene = session.scenes.get(BOSS_SCENE_ID)!;
  assert.equal(bossScene.def.pits?.length, 2);
  const pit = bossScene.def.pits![0];
  assert.equal(pit.area.shape, 'rect');
  if (pit.area.shape !== 'rect') return;

  const obstaclesBefore = (session.world.obstacles ?? []).map((obstacle) => ({ ...obstacle }));
  const hpBefore = session.player.hp;
  assert.ok((bossScene.def.zones ?? []).every((zone) => zone.id !== pit.id));
  assert.ok(obstaclesBefore.every((obstacle) => obstacle.id !== pit.id));
  const from = { x: pit.area.x - 4, y: pit.area.y };
  const to = { x: pit.area.x + 4, y: pit.area.y };
  session.player.pos = { ...from };
  assert.equal(segmentBlocked(session.world.obstacles, from, to, session.player.radius), false, 'pit does not block LOS');
  assert.deepEqual(navigationPoint(session.world.obstacles, session.world.bounds, from, to, session.player.radius), to, 'pit does not alter navigation');
  assert.deepEqual(resolveMove(session.world, session.player, to), to, 'pit does not block movement');
  session.player.pos = { x: pit.area.x, y: pit.area.y };
  const view = worldSessionView(session);
  const pitViews = view.zones.filter((zone) => zone.color === 'pit');
  assert.equal(pitViews.length, 2);
  assert.ok(pitViews.every((zone) => zone.depth === 0.8));
  assert.ok(pitViews.every((zone) => zone.shape.shape === 'aabb'));

  // Pits are not in SceneDef.zones, so scene membership and combat effects cannot
  // treat them as damage/status areas. The court obstacle list is untouched too.
  const sceneTick = tickScene(session.runtime, session.player.pos);
  assert.equal(sceneTick.activeZoneIds.includes(pit.id), false);
  tickSceneZoneEffects({
    world: session.world,
    player: session.player,
    pipeline: session.pipe,
    zones: bossScene.def.zones ?? [],
    activeZoneIds: sceneTick.activeZoneIds,
    timers: bossScene.zoneTimers,
    dtMs: FIXED_STEP_MS,
  });
  assert.equal(session.player.hp, hpBefore);
  assert.deepEqual(session.world.obstacles ?? [], obstaclesBefore);
});

test('world: hundreds of dead enemies stay in state but do not accumulate in the rendered view', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, 'training');
  const instance = session.scenes.get('training')!;
  const template = instance.targets[0];
  for (let i = 0; i < 300; i++) {
    const dead = {
      ...template,
      id: `dead_enemy_${i}`,
      alive: false,
      hp: 0,
      pos: { ...template.pos },
    };
    instance.world.actors.set(dead.id, dead);
    instance.targets.push(dead);
  }

  const view = worldSessionView(session);
  assert.equal(instance.targets.length >= 300, true, 'simulation history is retained');
  assert.equal(instance.world.actors.has('dead_enemy_299'), true, 'dead state is not destructively deleted');
  assert.equal(view.actors.some((actor) => actor.id.startsWith('dead_enemy_')), false, 'no gray corpse miniatures');
  assert.ok(view.actors.every((actor) => actor.alive || actor.kind === 'player'));
});
