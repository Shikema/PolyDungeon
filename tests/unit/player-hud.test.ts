import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMapSession } from '../../game/map-session.js';
import { mapSessionView } from '../../game/map-view.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { createRunSession } from '../../game/run-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { createBossArena } from '../../game/field.js';
import { fieldView } from '../../game/field-view.js';
import { drawMinimap } from '../../game/player-hud-ui.js';
import type { MinimapView } from '../../game/player-hud.js';

function heroSession() {
  const session = createMapSession();
  applyHeroClassToSession(session, 'warrior');
  session.world.timeMs = 1000;
  session.player.hp = 40;
  session.player.components.abilities = {
    cooldowns: { war_basic_cleave: 1420, war_base_turn: 1600 },
  };
  session.player.components.dodge = { cooldownUntilMs: 2500 };
  session.player.components.statuses = [{
    statusId: 'chilled', sourceId: 'debug', remainingMs: 1200, stacks: 3,
    tickAccumMs: 0, tickIndex: 0,
  }];
  return session;
}

test('player HUD panel reads canonical HP, progression, statuses and absolute cooldowns', () => {
  const session = heroSession();
  // Unlock the fixture's base kit explicitly; locked design bindings must not
  // appear as live abilities in the normal level-one save/restore fixture.
  Object.assign(session.player.components.heroProgression!.abilityLevels, {
    war_base_turn: 1,
    war_base_reach: 1,
    war_base_iron_front: 1,
  });
  const view = mapSessionView(session);
  const panel = view.playerPanel;
  assert.ok(panel);
  assert.equal(panel.hp, 40);
  assert.equal(panel.maxHp, 100);
  assert.equal(panel.hpRatio, 0.4);
  assert.equal(panel.className, 'Воин');
  assert.equal(panel.level, 1);
  assert.equal(panel.statuses.length, 1);
  assert.equal(panel.statuses[0].id, 'chilled');
  assert.equal(panel.statuses[0].stacks, 3);
  assert.equal(panel.statuses[0].remainingMs, 1200);
  assert.deepEqual(panel.passives.map((passive) => passive.id), ['war_base_iron_front', 'war_base_motion', 'war_base_reach', 'war_base_turn']);
  const automatic = panel.passives.find((passive) => passive.id === 'war_base_turn');
  assert.equal(automatic?.kind, 'auto-cast');
  assert.ok(automatic?.icon);
  assert.ok(automatic?.description);
  assert.equal(panel.cooldowns.some((cooldown) => cooldown.id === 'war_base_turn'), false);
  assert.ok(automatic?.details?.some((detail) => detail.includes('s') && !detail.includes('ms')));

  const basic = panel.cooldowns.find((cooldown) => cooldown.id === 'war_basic_cleave');
  assert.ok(basic);
  assert.equal(basic.remainingMs, 420);
  assert.equal(basic.progress, 0);
  assert.ok(basic.icon);
  assert.ok(basic.description);
  const dodge = panel.cooldowns.find((cooldown) => cooldown.id === 'dodge');
  assert.ok(dodge);
  assert.ok(dodge.icon);
  assert.ok(dodge.description);
  assert.equal(dodge.remainingMs, 1500);
  assert.equal(dodge.progress, 0.25);
});

test('player HUD omits metadata-only subclass bindings without hiding live basic/dodge cooldowns', () => {
  const session = createMapSession();
  applyHeroClassToSession(session, 'rogue', 'rog_assassin');
  const panel = mapSessionView(session).playerPanel;
  assert.ok(panel);
  const ids = panel.cooldowns.map((cooldown) => cooldown.id);
  assert.ok(ids.includes('rog_basic_dual_slash'));
  assert.ok(ids.includes('dodge'));
  assert.ok(!ids.includes('rog_assassin_shadow_strike'));
  assert.ok(!ids.includes('rog_assassin_smoke_bomb'));
  assert.ok(!ids.includes('rog_assassin_shadow_burst'));
  assert.equal(panel.passives.some((passive) => passive.id === 'rog_assassin_shadow'), false);
});

test('player HUD lists owned passives and leaves unavailable DPS explicitly empty', () => {
  const session = heroSession();
  session.player.components.skillset = {
    skills: {
      ember_ward: {
        level: 1, origin: 'acquired', depth: 0, passive: { damageDealtMult: 1.1 },
      },
    },
    triggerCooldowns: {},
    synergyCrafts: 0,
  };
  const panel = mapSessionView(session).playerPanel;
  assert.ok(panel);
  assert.deepEqual(panel.passives.map((passive) => passive.id), ['ember_ward', 'war_base_motion']);
  assert.equal(panel.dps, undefined, 'no damage-history tracker means no fabricated DPS value');
});

test('triggered owned skills use passive icons with their own cooldown metadata', () => {
  const session = heroSession();
  session.player.components.skillset = {
    skills: {
      frost_bolt: { level: 1, origin: 'acquired', depth: 0 },
    },
    triggerCooldowns: { frost_bolt: 1800 },
    synergyCrafts: 0,
  };
  const panel = mapSessionView(session).playerPanel;
  assert.ok(panel);
  const automatic = panel.passives.find((passive) => passive.id === 'frost_bolt');
  assert.equal(automatic?.kind, 'auto-cast');
  assert.ok(automatic?.icon);
  assert.ok(automatic?.cooldown);
  assert.equal(panel.cooldowns.some((cooldown) => cooldown.id === 'frost_bolt'), false);
  assert.ok(automatic?.details?.some((detail) => detail.includes('Автокаст')));
  assert.ok(automatic?.details?.some((detail) => detail.includes('s') && !detail.includes('ms')));
});

test('room minimap exposes canonical enemies, target, facing and door locks', () => {
  const session = createRunSession({ seed: 7, mode: 'release' });
  applyHeroClassToSession(session, 'rogue');
  session.player.facing = { x: 0, y: 1 };
  const view = mapSessionView(session);
  const map = view.minimap;
  assert.ok(map);
  assert.ok(map.enemies.length > 0);
  assert.ok(map.target);
  assert.deepEqual(map.player.facing, { x: 0, y: 1 });
  assert.equal(map.doors.length, 4);
  assert.ok(map.doors.every((door) => door.locked));
  assert.equal(map.objective, 'Clear the room');

  const castTarget = [...session.targets].reverse().find((target) => target.alive);
  assert.ok(castTarget);
  session.player.components.abilities = {
    cooldowns: {},
    cast: { abilityId: 'rog_basic_dual_slash', startedAtMs: 0, completesAtMs: 100, targetId: castTarget.id },
  };
  assert.equal(mapSessionView(session).minimap?.target?.id, castTarget.id,
    'an active canonical cast target wins over the nearest-enemy fallback');

  for (const target of session.targets) target.alive = false;
  const cleared = mapSessionView(session).minimap;
  assert.ok(cleared);
  assert.equal(cleared.enemies.length, 0);
  assert.equal(cleared.target, undefined);
  assert.ok(cleared.doors.every((door) => !door.locked));
  assert.equal(cleared.objective, 'Choose a door');
});

test('retained arena view includes player panel and live minimap objective', () => {
  const arena = createBossArena();
  const view = fieldView(arena);
  assert.equal(view.playerPanel?.hp, arena.player.hp);
  assert.equal(view.minimap?.objective, 'Enter the boss court');
  assert.equal(view.minimap?.bounds.minX, -50);
  assert.ok(view.minimap && view.minimap.enemies.some((enemy) => enemy.kind === 'boss'));
});

test('player HUD model survives v2 JSON restore without inventing state', () => {
  const session = heroSession();
  const before = mapSessionView(session);
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const after = mapSessionView(restored);
  assert.deepEqual(after.playerPanel, before.playerPanel);
  assert.deepEqual(after.minimap, before.minimap);
});

test('minimap drawing keeps world +Y and facing downward like the scene', () => {
  const arcs: Array<{ x: number; y: number }> = [];
  const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  let current = { x: 0, y: 0 };
  const context = {
    clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, fill() {}, stroke() {},
    arc(x: number, y: number) { arcs.push({ x, y }); },
    moveTo(x: number, y: number) { current = { x, y }; },
    lineTo(x: number, y: number) { lines.push({ x1: current.x, y1: current.y, x2: x, y2: y }); },
  };
  const canvas = { width: 200, height: 200, getContext: () => context } as unknown as HTMLCanvasElement;
  const map: MinimapView = {
    bounds: { minX: 0, maxX: 10, minY: 0, maxY: 10 },
    player: { x: 5, y: 8, facing: { x: 0, y: 1 } },
    enemies: [], doors: [], objective: 'test',
  };
  drawMinimap(canvas, map);
  const player = arcs.at(-1);
  assert.ok(player && player.y > 100, 'positive world Y is lower on the minimap');
  const facing = lines.at(-1);
  assert.ok(facing && facing.y2 > facing.y1, 'facing arrow uses the same Y orientation');
});

test('no-flashing retains canonical player panel and minimap data', () => {
  const session = heroSession();
  const normal = mapSessionView(session);
  const still = mapSessionView(session, { noFlashing: true });
  assert.deepEqual(still.playerPanel, normal.playerPanel);
  assert.deepEqual(still.minimap, normal.minimap);
  assert.equal(still.noFlashing, true);
});
