// tests/unit/q5-q8.test.ts
// Q5 shrinking arena (phase-3 lava ring), Q6 charge-lane spikes + temporary
// funnel walls (with knockback), Q7 arena modifiers (elemental surge /
// slippery floor / echo), Q8 perfect dodge and boss stagger immunity (mobs/elites
// are covered by tests/unit/stagger.test.ts),
// plus minion multi-obstacle navigation regressions and
// long-range hook coverage (corner campers).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createField, stepField, type FieldSession } from '../../game/field.js';
import { fieldView } from '../../game/field-view.js';
import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import { dist } from '../../engine/core/math.js';
import { damageEvent } from '../../engine/core/events.js';
import { pruneExpiredObstacles } from '../../engine/sim/collision.js';
import { isBossStaggered } from '../../engine/sim/boss.js';
import { abilityCooldownRemaining } from '../../engine/sim/abilities.js';
import { rollArenaModifier, ARENA_MODIFIERS } from '../../game/content/arena-modifiers.js';
import { createRNG } from '../../engine/core/rng.js';
import { stepFixed } from '../../engine/sim/simulation.js';
import { spawnSummons, tickSummons } from '../../engine/sim/summons.js';
import { recordSighting } from '../../engine/sim/perception.js';
import { BOSS_COURT, FIELD_PERFECT_DODGE_WINDOW_MS } from '../../game/content/field.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function runFor(s: FieldSession, ms: number, cmds = idle): void {
  const n = Math.round(ms / FIXED_STEP_MS);
  for (let i = 0; i < n; i++) stepField(s, cmds);
}

function armCourt(s: FieldSession): void {
  s.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  stepField(s, idle);
}

function dropToPhase3(s: FieldSession): void {
  const amount = s.boss.maxHp - Math.floor(s.boss.maxHp * 0.28);
  s.pipe.resolveEvent(s.world, damageEvent({ sourceId: 'player', targetId: 'boss', damageType: 'physical', amount }));
}

function tempWalls(s: FieldSession): number {
  return (s.world.obstacles ?? []).filter((o) => o.expiresAtMs !== undefined).length;
}

function summonsOf(s: FieldSession, defId: string) {
  if (!s.world.summons) return [];
  return [...s.world.summons.byId.values()].filter((i) => i.defId === defId);
}

// ---------------------------------------------------------------------------
// Q6 — charge lane: spike traps + temporary funnel walls
// ---------------------------------------------------------------------------

test('q6: charge lays spike traps on the lane and raises temporary funnel walls', () => {
  const s = createField();
  s.ctl.forceNextPattern = 'charge';
  // Player due WEST of the boss -> charge aim is 180deg (west); lane points west.
  armCourt(s);
  assert.equal(s.ctl.attack?.patternId, 'charge');
  runFor(s, 300);
  // Two spike traps spawned along the aim (forward placement).
  const spikes = summonsOf(s, 'spike_trap');
  assert.equal(spikes.length, 2, 'two spike traps');
  for (const sp of spikes) {
    const a = s.world.actors.get(sp.id);
    assert.ok(a, 'spike actor exists');
    assert.ok(a.pos.x < s.boss.pos.x, 'spike lies along the aim (west)');
    assert.ok(Math.abs(a.pos.y - s.boss.pos.y) < 1.5, 'spike is on the lane line');
  }
  // Funnel walls rose in the aim frame and carry an expiry.
  assert.ok(tempWalls(s) > 0, 'temporary funnel walls exist during the telegraph');
  const tw = (s.world.obstacles ?? []).filter((o) => o.expiresAtMs !== undefined);
  assert.ok(tw.every((o) => o.expiresAtMs! > s.world.timeMs), 'walls alive within their TTL');
});

test('q6: funnel walls expire after their TTL (pruned, no permanent geometry)', () => {
  const s = createField();
  s.ctl.forceNextPattern = 'charge';
  armCourt(s);
  runFor(s, 300);
  assert.ok(tempWalls(s) > 0);
  runFor(s, 2200); // beyond the 1900 ms TTL
  pruneExpiredObstacles(s.world);
  assert.equal(tempWalls(s), 0, 'all temporary walls pruned');
});

test('q6: leash reset removes fight-owned walls but preserves unrelated geometry', () => {
  const s = createField();
  s.ctl.forceNextPattern = 'charge';
  armCourt(s);
  runFor(s, 300);
  const unrelated = {
    id: 'temp_wall_unrelated',
    minX: 40,
    maxX: 41,
    minY: 40,
    maxY: 41,
    expiresAtMs: s.world.timeMs + 10000,
  };
  s.world.obstacles!.push(unrelated);
  assert.ok(tempWalls(s) > 1);

  s.player.pos = { x: 0, y: 0 };
  stepField(s, idle);
  assert.equal(s.fight.armed, false);
  assert.equal(
    (s.world.obstacles ?? []).filter((obstacle) => obstacle.expiresAtMs !== undefined && obstacle.id !== unrelated.id).length,
    0,
    'boss-owned funnel walls are removed with the fight',
  );
  assert.ok(s.world.obstacles!.some((obstacle) => obstacle.id === unrelated.id), 'unrelated temporary geometry is untouched');
});

test('q6: spike traps damage and knock back a player standing in the lane', () => {
  const s = createField();
  s.ctl.forceNextPattern = 'charge';
  armCourt(s);
  const spikes = summonsOf(s, 'spike_trap');
  assert.equal(spikes.length, 2);
  const a = s.world.actors.get(spikes[0].id)!;
  // Stand on the nearer spike just before its first pulse (arm 1000 ms).
  s.player.pos = { x: a.pos.x, y: a.pos.y };
  s.player.hp = 100;
  runFor(s, 1150);
  assert.ok(summonsOf(s, 'spike_trap').length > 0, 'spikes still alive');
  assert.ok(s.player.alive, 'player alive');
  assert.ok(s.player.hp < 100, 'spike pulse damaged the player');
  // The launch moved the player away from the spike.
  const moved = dist(s.player.pos, a.pos);
  assert.ok(moved > 0.4, `knockback launched the player (moved ${moved.toFixed(2)})`);
});

// ---------------------------------------------------------------------------
// Q5 — shrinking arena: phase-3 lava ring
// ---------------------------------------------------------------------------

test('q5: entering phase_3 lays a lava ring that burns the outer court', () => {
  const s = createField();
  armCourt(s);
  dropToPhase3(s);
  runFor(s, 7000); // through the deferred transition into phase_3
  assert.equal(s.ctl.current, 'phase_3');
  assert.equal(s.fight.lavaLaid, true);
  const tint = fieldView(s).zones.find(
    (zone) => zone.color === 'status-burn' && zone.shape.shape === 'aabb' && zone.shape.w === BOSS_COURT.w && zone.shape.h === BOSS_COURT.h,
  );
  assert.ok(tint, 'phase-3 court tint is exposed to the renderer');
  assert.deepEqual(tint.offset, BOSS_COURT.center, 'court tint uses a center offset, not a top-left offset');
  const lava = summonsOf(s, 'lava_pool');
  assert.ok(lava.length >= 20, `lava ring laid (${lava.length} pools)`);
  // Stand in a pool: it pulses damage on a period while the fight stays armed.
  const a = s.world.actors.get(lava[0].id)!;
  s.player.pos = { x: a.pos.x, y: a.pos.y };
  s.player.hp = 100;
  runFor(s, 2000);
  assert.equal(s.fight.armed, true, 'standing in the lava keeps the fight armed (inside the trigger)');
  assert.ok(s.player.hp < 100, 'lava pulses damage');
  assert.ok(s.player.alive);
});

test('q5: the leash reset removes the lava ring', () => {
  const s = createField();
  armCourt(s);
  dropToPhase3(s);
  runFor(s, 7000);
  assert.ok(summonsOf(s, 'lava_pool').length > 0);
  s.player.pos = { x: 0, y: 0 }; // leave the court
  stepField(s, idle);
  assert.equal(s.fight.armed, false);
  assert.equal(summonsOf(s, 'lava_pool').length, 0, 'lava removed with the fight');
  assert.equal(s.fight.lavaLaid, false);
});

// ---------------------------------------------------------------------------
// Q7 — arena modifiers
// ---------------------------------------------------------------------------

test('q7: modifier roll yields ~25% none / surge / slippery / echo', () => {
  const counts: Record<string, number> = {};
  for (let seed = 0; seed < 4000; seed++) {
    const m = rollArenaModifier(createRNG(seed));
    counts[m?.id ?? 'none'] = (counts[m?.id ?? 'none'] ?? 0) + 1;
  }
  for (const k of ['none', 'elemental_surge', 'slippery_floor', 'echo']) {
    assert.ok(counts[k] > 700 && counts[k] < 1300, `${k}: ${counts[k]} (expected ~1000)`);
  }
  assert.deepEqual(ARENA_MODIFIERS.map((m) => m.id), ['elemental_surge', 'slippery_floor', 'echo']);
});

test('q7: slippery floor gives the player inertia (glide after release)', () => {
  const s = createField();
  s.world.slippery = true;
  s.player.pos = { x: 0, y: 0 };
  // Drive east for 400 ms...
  runFor(s, 400, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
  const x1 = s.player.pos.x;
  // ...then release: on a slippery floor the player keeps gliding forward.
  runFor(s, 400, idle);
  assert.ok(s.player.pos.x > x1 + 0.3, `glides after release (${x1.toFixed(2)} -> ${s.player.pos.x.toFixed(2)})`);
  // Control: without the modifier, releasing stops dead.
  const c = createField();
  c.world.slippery = false;
  c.player.pos = { x: 0, y: 0 };
  runFor(c, 400, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
  const cx = c.player.pos.x;
  runFor(c, 400, idle);
  assert.ok(Math.abs(c.player.pos.x - cx) < 0.05, 'dry floor stops instantly');
});

test('q7: echo duplicates every 2nd main cast into the background slot', () => {
  const s = createField();
  s.ctl.echoEverySecondCast = true;
  s.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  let echoes = 0;
  let prevBg: string | null = null;
  for (let i = 0; i < 3000 && s.ctl.mainCastCount < 6; i++) {
    const before = s.ctl.mainCastCount;
    stepField(s, idle);
    if (s.ctl.mainCastCount !== before && s.ctl.mainCastCount % 2 === 0) {
      // An even-numbered main cast just started: the background slot must hold a duplicate.
      if (s.ctl.backgroundAttack) echoes += 1;
    }
    const bg = s.ctl.backgroundAttack?.patternId ?? null;
    if (bg && bg !== prevBg) prevBg = bg;
  }
  assert.ok(s.ctl.mainCastCount >= 4, `several casts ran (${s.ctl.mainCastCount})`);
  assert.ok(echoes >= 1, 'at least one echo duplicate appeared');
});

// ---------------------------------------------------------------------------
// Q8 — stagger + perfect dodge
// ---------------------------------------------------------------------------

test('q8: field boss is immune to punish stagger', () => {
  const s = createField();
  assert.ok(s.defs.statuses.tryGet('staggered'), 'Q8 status is registered in field content');
  s.ctl.forceNextPattern = 'cleave';
  armCourt(s);
  const attack = s.ctl.attack;
  assert.ok(attack, 'forced cleave started');
  attack.stage = 'recovery';
  attack.stageElapsedMs = 0;
  s.ctl.backgroundAttack = null;
  s.attackCooldownMs = 999; // isolate the explicit pipeline hits from auto-attack

  for (let hit = 0; hit < 3; hit += 1) {
    s.pipe.resolveEvent(s.world, damageEvent({
      sourceId: 'player', targetId: 'boss', damageType: 'physical', amount: 1, abilityId: 'slash',
    }));
  }
  assert.equal(s.ctl.punishHitCount, 0, 'bosses do not accumulate punish hits');
  assert.equal(s.ctl.recoveryCut, 1, 'boss recovery is never cut');
  assert.equal(isBossStaggered(s.world, s.ctl), false, 'boss is stagger-immune');
  assert.equal(s.boss.components.statuses?.some((st) => st.statusId === 'staggered') ?? false, false);
  assert.strictEqual(s.ctl.attack, attack, 'boss recovery is untouched');
});

test('minions: adjutant navigates around the south pillar to a player behind it', () => {
  const s = createField();
  // Player tucked south of the south pillar, near the south wall. The adjutant
  // has no line of sight to the player; it paths there on the SHARED sighting
  // (recorded here as if the boss saw the player and told everyone).
  s.player.pos = { x: 27.5, y: -9.5 };
  recordSighting(s.world, 'boss', s.player.pos);
  const ids = spawnSummons(s.world, s.defs, s.pipe, { x: s.boss.pos.x, y: s.boss.pos.y }, 'boss', [
    { defId: 'adjutant', count: 1, radius: 4.5, jitter: 0 },
  ]);
  const a = s.world.actors.get(ids[0])!;
  const d0 = dist(a.pos, s.player.pos);
  assert.ok(d0 > 8, `spawned far from the player (${d0.toFixed(1)})`);
  let pathLen = 0;
  let prev = { ...a.pos };
  for (let i = 0; i < 360; i++) {
    stepFixed(s.sim, FIXED_STEP_MS);
    tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
    const cur = s.world.actors.get(ids[0]);
    assert.ok(cur, 'adjutant alive');
    pathLen += dist(prev, cur.pos);
    prev = { ...cur.pos };
  }
  const endD = dist(s.world.actors.get(ids[0])!.pos, s.player.pos);
  assert.ok(pathLen > d0 * 0.8, `adjutant travelled (${pathLen.toFixed(1)} of ${d0.toFixed(1)} straight-line)`);
  assert.ok(endD <= 1.7, `adjutant reached melee behind the pillar (d=${endD.toFixed(2)})`);
});

test('hook: the boss hooks a player camping in the far corner', () => {
  const s = createField();
  const corner = { x: 48.3, y: 10.8 }; // NE corner hug: ~18 units from the boss
  assert.ok(dist(s.boss.pos, corner) > 17, 'corner is beyond the old hook reach (16)');
  let hookCasts = 0;
  let pullEvents = 0;
  let lastId: string | null = null;
  let prevPulls = 0;
  for (let i = 0; i < 5400 && pullEvents === 0; i++) { // up to ~90 s of fight
    s.player.pos = { ...corner }; // pin: measure repeated attempts, not one drag
    s.player.hp = Math.max(s.player.hp, 10);
    stepField(s, idle);
    const id = s.ctl.lastPatternId;
    if (id === 'hook' && lastId !== 'hook' && s.ctl.attack?.patternId === 'hook') hookCasts += 1;
    lastId = id;
    const pulls = s.world.pulls?.length ?? 0;
    if (pulls > prevPulls) pullEvents += pulls - prevPulls;
    prevPulls = pulls;
  }
  assert.ok(hookCasts >= 1, 'boss threw the hook at the corner camper');
  assert.ok(pullEvents >= 1, 'the hook caught and dragged the corner camper');
});

test('q8: perfect dodge — leaving the shape just before detonation grants adrenaline', () => {
  const s = createField();
  s.ctl.forceNextPattern = 'cleave'; // 1300 ms telegraph, cone aimed west at the player
  s.player.pos = { x: s.boss.pos.x - 4, y: s.boss.pos.y };
  stepField(s, idle);
  // Stay inside the cone until ~150 ms before detonation.
  let guard = 0;
  while (guard++ < 200) {
    stepField(s, idle);
    const atk = s.ctl.attack;
    if (atk && atk.stage === 'telegraph' && atk.stageElapsedMs >= 1300 - FIELD_PERFECT_DODGE_WINDOW_MS) break;
  }
  assert.equal(s.dodge.wasInDanger, true, 'player was inside the telegraph shape');
  // Step out (north, still inside the court).
  s.player.pos = { x: s.boss.pos.x, y: s.boss.pos.y + 8 };
  s.attackCooldownMs = 999;
  stepField(s, idle);
  const adm = (s.player.components.statuses ?? []).find(
    (x) => x.statusId === 'adrenaline' && x.remainingMs > 0,
  );
  assert.ok(adm, 'adrenaline granted for the perfect dodge');
  assert.equal(adm.modifiers?.speedMult, 1.3, '+30% speed');
  assert.equal(s.attackCooldownMs, 0, 'attack cooldown refunded');
  assert.equal(abilityCooldownRemaining(s.player, 'slash', s.world.timeMs), 0, 'runtime cooldown refunded too');
});

test('q8: leaving the shape long before detonation grants nothing', () => {
  const s = createField();
  s.ctl.forceNextPattern = 'cleave';
  s.player.pos = { x: s.boss.pos.x - 4, y: s.boss.pos.y };
  stepField(s, idle);
  runFor(s, 300); // still ~1000 ms of telegraph left
  assert.equal(s.dodge.wasInDanger, true);
  s.player.pos = { x: s.boss.pos.x, y: s.boss.pos.y + 8 };
  stepField(s, idle);
  const adm = (s.player.components.statuses ?? []).some((x) => x.statusId === 'adrenaline');
  assert.equal(adm, false, 'an early exit is a normal dodge, not a perfect one');
});
