// tests/unit/stagger.test.ts
// Q8 punish stagger scope: ordinary mobs get the full stun, elites get half of the
// content duration, and bosses are immune. Pure Node — no DOM.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDefinitionSet, type DefinitionSet } from '../../engine/core/definitions.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import type { CombatPipeline } from '../../engine/core/combat-contracts.js';
import { damageEvent, statusApplyEvent } from '../../engine/core/events.js';
import { createWorld, addActor, type World } from '../../engine/sim/world.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import {
  createBossController,
  isBossStaggered,
  tickBoss,
  type BossController,
} from '../../engine/sim/boss.js';
import { instrumentBossStagger, Q8_STAGGER_STATUS_ID } from '../../engine/sim/stagger.js';
import { setAbilityCooldown } from '../../engine/sim/abilities.js';
import { createMapSession, stepMapSession } from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { createEliteArena, stepField } from '../../game/field.js';
import { BOSS_COURT } from '../../game/content/field.js';

const STAGGER_DURATION_MS = 1000;

interface Setup {
  defs: DefinitionSet;
  world: World;
  pipe: CombatPipeline;
  target: Actor;
  player: Actor;
  ctl: BossController;
}

function makeSetup(kind: 'enemy' | 'elite' | 'boss'): Setup {
  const defs = createDefinitionSet();
  defs.statuses.register({
    id: Q8_STAGGER_STATUS_ID,
    kind: 'stun',
    durationMs: STAGGER_DURATION_MS,
    stacking: 'refresh',
    modifiers: { speedMult: 0, damageTakenMult: 1.25 },
  });
  defs.abilities.register({ id: 'slam_hit', damageType: 'physical', baseAmount: 1 });
  defs.bossPatterns.register({
    id: 'slam',
    phases: ['phase_1'],
    telegraphMs: 100,
    activeMs: 50,
    recoveryMs: 1000,
    dangerArea: { shape: 'aabb', w: 10, h: 10 },
    abilityId: 'slam_hit',
  });

  const world = createWorld({ seed: 1, bounds: { minX: -800, minY: -800, maxX: 800, maxY: 800 } });
  const target = createActor({
    id: 'target',
    def: {
      id: 'target',
      kind,
      team: 'enemy',
      maxHp: 400,
      radius: 10,
      speed: 0,
      ...(kind === 'boss' ? { phase: 'phase_1' as const } : {}),
    },
    pos: { x: 0, y: 0 },
  });
  const player = createActor({
    id: 'player',
    def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 10, speed: 100 },
    pos: { x: 0, y: 0 },
  });
  addActor(world, target);
  addActor(world, player);
  const pipe = createCombatPipeline({ definitions: defs });
  const ctl = createBossController(world, { bossId: 'target', defs });
  instrumentBossStagger(pipe, () => [ctl]);
  return { defs, world, pipe, target, player, ctl };
}

/** Start the forced pattern and put its slot into the recovery/punish window. */
function openRecovery(s: Setup): void {
  s.ctl.forceNextPattern = 'slam';
  tickBoss(s.world, s.ctl, 50, s.pipe);
  const attack = s.ctl.attack;
  assert.ok(attack, 'forced slam started');
  attack.stage = 'recovery';
  attack.stageElapsedMs = 0;
}

function hit(s: Setup): void {
  s.pipe.resolveEvent(s.world, damageEvent({
    sourceId: 'player',
    targetId: 'target',
    damageType: 'physical',
    amount: 1,
  }));
}

function staggerStatus(s: Setup) {
  return s.target.components.statuses?.find((st) => st.statusId === Q8_STAGGER_STATUS_ID);
}

test('q8: ordinary mob is staggered for the full content duration after three recovery hits', () => {
  const s = makeSetup('enemy');
  openRecovery(s);
  hit(s);
  hit(s);
  assert.equal(s.ctl.punishHitCount, 2, 'two hits are counted');
  assert.equal(isBossStaggered(s.world, s.ctl), false, 'two hits do not stagger yet');

  hit(s);
  const status = staggerStatus(s);
  assert.ok(status, 'third hit applies the staggered status');
  assert.equal(status.remainingMs, STAGGER_DURATION_MS, 'mobs get the full duration');
  assert.equal(isBossStaggered(s.world, s.ctl), true);
  assert.equal(s.ctl.recoveryCut, 0.75, 'the recovery-cut primitive is armed');

  const attack = s.ctl.attack;
  tickBoss(s.world, s.ctl, 50, s.pipe);
  assert.strictEqual(s.ctl.attack, attack, 'the stun freezes without discarding the recovery');
  assert.equal(s.ctl.attack?.stage, 'recovery');
});

test('q8: elite is staggered for exactly half of the content duration', () => {
  const s = makeSetup('elite');
  openRecovery(s);
  hit(s);
  hit(s);
  hit(s);
  const status = staggerStatus(s);
  assert.ok(status, 'elite receives the staggered status');
  assert.equal(status.remainingMs, STAGGER_DURATION_MS / 2, 'elite duration is 50%');
  assert.equal(isBossStaggered(s.world, s.ctl), true);
});

test('q8: boss is immune — no punish hits, no status and no recovery cut', () => {
  const s = makeSetup('boss');
  openRecovery(s);
  hit(s);
  hit(s);
  hit(s);
  assert.equal(s.ctl.punishHitCount, 0, 'bosses do not accumulate punish hits');
  assert.equal(staggerStatus(s), undefined, 'boss never receives the staggered status');
  assert.equal(isBossStaggered(s.world, s.ctl), false);
  assert.equal(s.ctl.recoveryCut, 1, 'boss recovery is never cut');

  // Immunity also holds if a stagger status arrives through another event path.
  s.pipe.resolveEvent(s.world, statusApplyEvent({
    sourceId: 'player',
    targetId: 'target',
    statusId: Q8_STAGGER_STATUS_ID,
  }));
  assert.equal(isBossStaggered(s.world, s.ctl), false, 'boss cannot be frozen by stagger');
  const attack = s.ctl.attack;
  tickBoss(s.world, s.ctl, 50, s.pipe);
  assert.strictEqual(s.ctl.attack, attack, 'boss keeps its attack state while staggered data exists');
});

test('q8: hits outside a recovery window do not count toward stagger', () => {
  const s = makeSetup('enemy');
  hit(s);
  assert.equal(s.ctl.punishHitCount, 0);
  assert.equal(isBossStaggered(s.world, s.ctl), false);
  assert.equal(staggerStatus(s), undefined);
});

test('q8: a live map mob receives the full stagger through the scene pipeline', () => {
  const session = createMapSession();
  // Keep the scripted hits isolated from auto-attack and hero abilities.
  session.attackCooldownMs = 1_000_000_000;
  setAbilityCooldown(session.player, 'arc_bolt', Number.MAX_SAFE_INTEGER);
  const summoned = summonMapDebugActor(session, 'training_dummy');
  assert.equal(summoned.ok, true, summoned.reason ?? 'debug mob could not be summoned');
  const actor = session.world.actors.get(summoned.id!)!;
  const ctl = session.aiControllers.get(actor.id);
  assert.ok(ctl, 'map mob owns a scene controller');

  ctl.forceNextPattern = 'cleave';
  stepMapSession(session, [{ actorId: 'player', moveX: 0, moveY: 0 }]);
  const attack = ctl.attack;
  assert.ok(attack, 'mob started its pattern');
  attack.stage = 'recovery';
  attack.stageElapsedMs = 0;

  for (let i = 0; i < 3; i += 1) {
    session.pipe.resolveEvent(session.world, damageEvent({
      sourceId: 'player', targetId: actor.id, damageType: 'physical', amount: 1,
    }));
  }
  const status = actor.components.statuses?.find((st) => st.statusId === Q8_STAGGER_STATUS_ID);
  assert.ok(status, 'live map pipeline applies the stagger');
  assert.equal(status.remainingMs, STAGGER_DURATION_MS, 'map mob gets the full duration');
  assert.equal(isBossStaggered(session.world, ctl), true);
});

test('q8: a live elite arena applies exactly half duration', () => {
  const field = createEliteArena();
  field.attackCooldownMs = 999;
  setAbilityCooldown(field.player, 'arc_bolt', Number.MAX_SAFE_INTEGER);
  field.ctl.forceNextPattern = 'cleave';
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  stepField(field, [{ actorId: 'player', moveX: 0, moveY: 0 }]);
  const attack = field.ctl.attack;
  assert.ok(attack, 'elite started its pattern');
  attack.stage = 'recovery';
  attack.stageElapsedMs = 0;

  for (let i = 0; i < 3; i += 1) {
    field.pipe.resolveEvent(field.world, damageEvent({
      sourceId: 'player', targetId: field.boss.id, damageType: 'physical', amount: 1,
    }));
  }
  const status = field.boss.components.statuses?.find((st) => st.statusId === Q8_STAGGER_STATUS_ID);
  assert.ok(status, 'elite arena pipeline applies the stagger');
  assert.equal(status.remainingMs, STAGGER_DURATION_MS / 2, 'elite gets 50% duration');
  assert.equal(isBossStaggered(field.world, field.ctl), true);
});
