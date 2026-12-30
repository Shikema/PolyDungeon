// tests/unit/boss.test.ts
// Step 5 — Soulslike boss state machine tests (the §6 required minimum):
//  1. a telegraphed deadly attack can be escaped into a safe segment;
//  2. remaining in the danger zone produces the INTENDED result (not accidental instakill);
//  3. recovery creates a usable counterattack window;
//  4. wrong-phase / escaped-zone contexts do NOT trigger execution;
//  5. a phase transition cannot skip or duplicate an attack state.
// Pure Node — no DOM.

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
  tickBoss,
  requestPhaseTransition,
  isPunishWindow,
  bossStage,
  isInDanger,
  isPhaseTransition,
  resetBossFight,
  pointInZone,
  type BossController,
} from '../../engine/sim/boss.js';

// ---------------------------------------------------------------------------
// Fixture: boss 'warden' in explicit phase_2 with two patterns:
//  - 'nova':   execution telegraph — big circle danger, with a SAFE SEGMENT (off-center
//              aabb) that a player can run to during the telegraph;
//  - 'slam':   ordinary aabb damage hit.
// ---------------------------------------------------------------------------

const T = {
  novaTelegraph: 2000,
  novaActive: 200,
  novaRecovery: 1000,
  slamTelegraph: 800,
  slamActive: 150,
  slamRecovery: 1200,
};

interface Setup {
  defs: DefinitionSet;
  world: World;
  pipe: CombatPipeline;
  boss: Actor;
  player: Actor;
  ctl: BossController;
}

function makeSetup(
  opts: { playerPos?: { x: number; y: number }; triggers?: { hpBelow: number; to: 'phase_3' }[]; firstPattern?: string; phaseTransitionMs?: number } = {},
): Setup {
  const defs = createDefinitionSet();
  defs.statuses.register({ id: 'chilled', kind: 'slow', durationMs: 5000, modifiers: { speedMult: 0.5 } });
  defs.abilities.register({ id: 'slam_hit', damageType: 'physical', baseAmount: 12 });
  defs.bossPatterns.register({
    id: 'nova',
    phases: ['phase_2'],
    telegraphMs: T.novaTelegraph,
    activeMs: T.novaActive,
    recoveryMs: T.novaRecovery,
    dangerArea: { shape: 'circle', radius: 150 },
    // Safe segment: a rectangle OUTSIDE the danger circle's core. Because the circle is
    // centered on the boss (origin), we model the safe pocket as a narrow aabb at the
    // eastern edge: any point inside it is safe from THIS attack only.
    safeSegments: [{ shape: 'aabb', w: 60, h: 60, offset: { x: 180, y: 0 } }],
    execution: true,
    abilityId: 'annihilation',
  });
  defs.bossPatterns.register({
    id: 'slam',
    phases: ['phase_2'],
    telegraphMs: T.slamTelegraph,
    activeMs: T.slamActive,
    recoveryMs: T.slamRecovery,
    dangerArea: { shape: 'aabb', w: 120, h: 120 },
    abilityId: 'slam_hit',
  });

  const world = createWorld({ seed: 1, bounds: { minX: -800, minY: -800, maxX: 800, maxY: 800 } });
  const boss = createActor({
    id: 'boss',
    def: { id: 'warden', kind: 'boss', team: 'enemy', maxHp: 400, radius: 24, speed: 40, phase: 'phase_2' },
    pos: { x: 0, y: 0 },
  });
  const player = createActor({
    id: 'player',
    def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 10, speed: 100 },
    pos: opts.playerPos ?? { x: 0, y: 0 },
  });
  addActor(world, boss);
  addActor(world, player);
  const pipe = createCombatPipeline({ definitions: defs });
  const ctl = createBossController(world, { bossId: 'boss', defs, phaseTriggers: opts.triggers, phaseTransitionMs: opts.phaseTransitionMs ?? 0 });
  // Pattern ORDER in the controller is random (seeded); tests that exercise a specific
  // pattern force the first pick through the debug hook.
  ctl.forceNextPattern = opts.firstPattern ?? 'nova';
  return { defs, world, pipe, boss, player, ctl };
}

/** Tick the boss in 50ms increments for `totalMs`. */
function tickBossFor(s: Setup, totalMs: number, ctl = s.ctl): void {
  let left = totalMs;
  while (left > 0) {
    const step = Math.min(50, left);
    tickBoss(s.world, ctl, step, s.pipe);
    left -= step;
  }
}

// ---------------------------------------------------------------------------
// §6.1 — telegraphed deadly attack can be escaped into a safe segment
// ---------------------------------------------------------------------------

test('§6.1 escape: player runs into a safe segment during telegraph → survives the execution nova', () => {
  const s = makeSetup({ playerPos: { x: 0, y: 0 } });
  tickBoss(s.world, s.ctl, 50, s.pipe);
  assert.equal(bossStage(s.ctl), 'telegraph');
  assert.equal(s.ctl.attack!.patternId, 'nova');

  // The safe segment is the aabb at origin+(180,0), 60x60 → point (180,0) is inside it
  // and outside the 150-radius danger circle: safe relative to THIS attack.
  s.player.pos = { x: 180, y: 0 };
  assert.equal(
    isInDanger(s.player.pos, { x: 0, y: 0 }, s.defs.bossPatterns.get('nova')),
    false,
    'safe segment must never be in danger',
  );

  tickBossFor(s, T.novaTelegraph + T.novaActive + 100);
  assert.equal(s.player.hp, 100, 'player in the safe segment must not be executed');
  assert.equal(s.player.alive, true);
  assert.equal(bossStage(s.ctl), 'recovery', 'attack resolved and moved to its recovery window');
});

test('§6.1b safety is pattern-specific: the same point can be safe from one attack and not another', () => {
  const s = makeSetup();
  const nova = s.defs.bossPatterns.get('nova');
  const slam = s.defs.bossPatterns.get('slam');
  const origin = { x: 0, y: 0 };

  // (100, 0): inside nova's danger circle (r=150), not in its safe aabb.
  assert.equal(isInDanger({ x: 100, y: 0 }, origin, nova), true);
  // (100, 0): outside slam's 120x120 aabb (half-extent 60).
  assert.equal(isInDanger({ x: 100, y: 0 }, origin, slam), false);
  // (180, 0): inside nova's safe segment; outside both danger areas.
  assert.equal(isInDanger({ x: 180, y: 0 }, origin, nova), false);
  // (20, 20): inside both danger areas; nova is lethal there, slam only damages.
  assert.equal(isInDanger({ x: 20, y: 20 }, origin, nova), true);
  assert.equal(isInDanger({ x: 20, y: 20 }, origin, slam), true);
  assert.equal(pointInZone({ x: 180, y: 0 }, origin, nova.safeSegments![0]), true);
});

// ---------------------------------------------------------------------------
// §6.2 — staying in the danger zone produces the intended result
// ---------------------------------------------------------------------------

test('§6.2 stay: standing in the danger zone at detonation executes — intended, not accidental', () => {
  const s = makeSetup({ playerPos: { x: 30, y: 0 } }); // inside radius 150, player never moves
  tickBossFor(s, T.novaTelegraph + 10);
  assert.equal(bossStage(s.ctl), 'active');
  assert.equal(s.player.alive, false, 'player who stayed in the zone is executed');
  assert.equal(s.player.hp, 0);
});

test('§6.2b stay (ordinary pattern): remaining in the zone takes the ordinary hit, no instant kill', () => {
  const s = makeSetup({ playerPos: { x: 10, y: 10 }, firstPattern: 'slam' });
  tickBossFor(s, T.slamTelegraph + 10);
  assert.equal(s.ctl.attack!.patternId, 'slam');
  assert.equal(bossStage(s.ctl), 'active');
  assert.equal(s.player.alive, true, 'slam is ordinary damage — no instant kill');
  assert.equal(s.player.hp, 100 - 12, 'ordinary hit applied through the same damage path');
});

// ---------------------------------------------------------------------------
// §6.3 — recovery creates a usable counterattack window
// ---------------------------------------------------------------------------

test('§6.3 punish: recovery opens a usable window; normal attacks land during it, window is time-bounded', () => {
  const s = makeSetup({ playerPos: { x: 400, y: 0 } }); // far outside: nova has no effect
  tickBoss(s.world, s.ctl, 50, s.pipe);
  assert.equal(bossStage(s.ctl), 'telegraph');
  assert.equal(isPunishWindow(s.ctl), false);

  tickBossFor(s, T.novaTelegraph + T.novaActive + 10); // through telegraph + active
  assert.equal(bossStage(s.ctl), 'recovery');
  assert.equal(isPunishWindow(s.ctl), true, 'recovery IS the punish window');

  // The player punishes with a normal attack through the same combat-event path.
  const r = s.pipe.resolveEvent(
    s.world,
    damageEvent({ sourceId: 'player', targetId: 'boss', damageType: 'physical', amount: 25, abilityId: 'slash' }),
  ) as { dealt: number };
  assert.equal(r.dealt, 25);
  assert.equal(s.boss.hp, 400 - 25);

  tickBossFor(s, T.novaRecovery + 10); // window closes after recoveryMs
  assert.equal(isPunishWindow(s.ctl), false, 'window closed after recovery');
});

// ---------------------------------------------------------------------------
// §6.4 — wrong-phase / escaped-zone contexts do not trigger execution
// ---------------------------------------------------------------------------

test('§6.4a wrong phase at detonation: no execution', () => {
  const s = makeSetup({ playerPos: { x: 30, y: 0 } });
  tickBoss(s.world, s.ctl, 50, s.pipe);
  assert.equal(s.ctl.attack!.patternId, 'nova');

  // Simulate an inconsistent context: the boss actor's explicit phase flips mid-telegraph
  // while the controller still believes phase_2. The execute event carries phase_2; the
  // pipeline re-validates against the actor → wrong phase → execution rejected.
  s.boss.phase = 'phase_1';

  tickBossFor(s, T.novaTelegraph + 10);
  assert.equal(s.player.alive, true, 'wrong-phase context must not execute');
  assert.equal(s.player.hp, 100);
});

test('§6.4b escaped-zone context at the last instant: inDangerZone=false → no execution', () => {
  const s = makeSetup({ playerPos: { x: 30, y: 0 } });
  tickBoss(s.world, s.ctl, 50, s.pipe);
  tickBossFor(s, T.novaTelegraph - 55); // stop just before detonation
  s.player.pos = { x: 500, y: 0 }; // slips out at the final instant
  tickBossFor(s, 20); // crosses into active → detonation
  assert.equal(s.player.alive, true);
  assert.equal(s.player.hp, 100);
});

// ---------------------------------------------------------------------------
// §6.5 — phase transition cannot skip or duplicate an attack state
// ---------------------------------------------------------------------------

test('§6.5a transitions: only the next explicit phase is allowed (no skip, no back, no duplicate)', () => {
  const s = makeSetup(); // explicit current = phase_2 → next = phase_3
  const skip = requestPhaseTransition(s.world, s.ctl, 'phase_4');
  assert.equal(skip.ok, false);
  assert.match(skip.reason!, /cannot skip/i);

  assert.equal(requestPhaseTransition(s.world, s.ctl, 'phase_1').ok, false);

  const same = requestPhaseTransition(s.world, s.ctl, 'phase_2');
  assert.equal(same.ok, false);
  assert.match(same.reason!, /duplicate/i);

  const ok = requestPhaseTransition(s.world, s.ctl, 'phase_3');
  assert.equal(ok.ok, true);
  assert.equal(ok.deferred, false);
  assert.equal(s.ctl.current, 'phase_3');
  assert.equal(s.boss.phase, 'phase_3');
});

test('§6.5b transition during an attack is DEFERRED — attack state neither skipped nor duplicated', () => {
  const s = makeSetup({ playerPos: { x: 400, y: 0 } });
  tickBoss(s.world, s.ctl, 50, s.pipe); // nova telegraph in phase_2
  assert.equal(s.ctl.attack!.patternId, 'nova');

  const req = requestPhaseTransition(s.world, s.ctl, 'phase_3');
  assert.equal(req.ok, true);
  assert.equal(req.deferred, true);
  assert.equal(s.ctl.current, 'phase_2', 'phase unchanged while the attack is live');
  assert.equal(s.ctl.attack!.patternId, 'nova', 'attack state untouched');
  assert.equal(bossStage(s.ctl), 'telegraph');

  tickBossFor(s, T.novaTelegraph + T.novaActive + T.novaRecovery + 10);
  assert.equal(s.ctl.current, 'phase_3', 'transition applied only after the attack completes');
  assert.equal(s.boss.phase, 'phase_3');
});

test('§6.5c hp-triggered phase change mid-attack is deferred, never mid-swing', () => {
  const s = makeSetup({ playerPos: { x: 400, y: 0 }, triggers: [{ hpBelow: 0.5, to: 'phase_3' }] });
  tickBoss(s.world, s.ctl, 50, s.pipe);
  assert.equal(bossStage(s.ctl), 'telegraph');

  // Drop the boss below 50% hp mid-telegraph.
  s.pipe.resolveEvent(
    s.world,
    damageEvent({ sourceId: 'player', targetId: 'boss', damageType: 'physical', amount: 250 }),
  );
  tickBoss(s.world, s.ctl, 50, s.pipe);
  assert.equal(s.ctl.current, 'phase_2', 'phase unchanged while an attack is in progress');
  assert.equal(s.ctl.pendingPhase, 'phase_3', 'transition queued');
  assert.equal(s.ctl.attack!.patternId, 'nova');

  tickBossFor(s, T.novaTelegraph + T.novaActive + T.novaRecovery + 100);
  assert.equal(s.ctl.current, 'phase_3');
  assert.equal(s.boss.phase, 'phase_3');
});

test('§6.5d pattern rotation: clean stage sequence, no duplicate or skipped attack state', () => {
  const s = makeSetup({ playerPos: { x: 400, y: 0 } });
  const stages: string[] = [];
  let last = '';
  const totalCycle = T.novaTelegraph + T.novaActive + T.novaRecovery + T.slamTelegraph + T.slamActive + T.slamRecovery;
  for (let i = 0; i < Math.ceil(totalCycle / 50) + 1; i++) {
    tickBoss(s.world, s.ctl, 50, s.pipe);
    const st = `${s.ctl.attack?.patternId ?? 'idle'}:${bossStage(s.ctl) ?? '-'}`;
    if (st !== last) stages.push(st);
    last = st;
  }
  // One idle tick separates attacks (finish-attack tick is still 'recovery', the next
  // tick picks the following pattern). Filter idle to get the attack sequence.
  const active = stages.filter((x) => x !== 'idle:-');
  assert.deepEqual(active.slice(0, 6), [
    'nova:telegraph',
    'nova:active',
    'nova:recovery',
    'slam:telegraph',
    'slam:active',
    'slam:recovery',
  ]);
  // After the cycle the machine is idle and starts the next pattern deterministically.
  assert.ok(active.length >= 6);
});

// ---------------------------------------------------------------------------
// §6.6 — phase transition as an event (invulnerable shift window + reset)
// ---------------------------------------------------------------------------

test('§6.6a phase shift: boss is invulnerable, no pattern starts until the window ends', () => {
  const s = makeSetup({ playerPos: { x: 400, y: 0 }, phaseTransitionMs: 1000 });
  const res = requestPhaseTransition(s.world, s.ctl, 'phase_3', s.pipe);
  assert.equal(res.ok, true);
  assert.equal(res.deferred, false);
  assert.equal(isPhaseTransition(s.ctl), true);
  assert.equal(s.ctl.transition!.from, 'phase_2');
  assert.equal(s.ctl.transition!.to, 'phase_3');
  assert.equal(s.ctl.transition!.totalMs, 1000);
  assert.equal(s.boss.invulnerable, true);

  // Damage and execution through the pipeline are blocked by invulnerability.
  const hpBefore = s.boss.hp;
  const hit = s.pipe.resolveEvent(
    s.world,
    damageEvent({ sourceId: 'player', targetId: 'boss', damageType: 'physical', amount: 50 }),
  );
  assert.equal(hit.kind === 'damage', true);
  assert.equal(hit.kind === 'damage' && hit.dealt, 0);
  assert.equal(hit.kind === 'damage' && hit.blocked, 50);
  assert.equal(s.boss.hp, hpBefore);

  tickBossFor(s, 900);
  assert.equal(isPhaseTransition(s.ctl), true);
  assert.equal(s.ctl.attack, null, 'no attack starts during the shift');
  assert.equal(s.boss.invulnerable, true);

  tickBossFor(s, 150);
  assert.equal(isPhaseTransition(s.ctl), false);
  assert.equal(s.boss.invulnerable, false, 'invulnerability ends with the shift');
  assert.equal(s.ctl.current, 'phase_3');
});

test('§6.6b phase shift clears active statuses through the statusRemove path', () => {
  const s = makeSetup({ phaseTransitionMs: 500 });
  s.pipe.resolveEvent(
    s.world,
    statusApplyEvent({ sourceId: 'player', targetId: 'boss', statusId: 'chilled' }),
  );
  assert.equal(s.boss.components.statuses?.length, 1);
  requestPhaseTransition(s.world, s.ctl, 'phase_3', s.pipe);
  assert.equal(s.boss.components.statuses?.length ?? 0, 0);
});

test('§6.6c a transition requested during a shift is deferred until it ends', () => {
  const s = makeSetup({ phaseTransitionMs: 600 });
  assert.equal(requestPhaseTransition(s.world, s.ctl, 'phase_3', s.pipe).ok, true);
  const next = requestPhaseTransition(s.world, s.ctl, 'phase_4', s.pipe);
  assert.equal(next.ok, true);
  assert.equal(next.deferred, true);
  assert.equal(s.ctl.current, 'phase_3');
  tickBossFor(s, 650);
  assert.equal(s.ctl.current, 'phase_4');
  assert.equal(isPhaseTransition(s.ctl), true);
});

test('§6.6d leash reset clears the phase-shift state and invulnerability', () => {
  const s = makeSetup({ phaseTransitionMs: 1000 });
  requestPhaseTransition(s.world, s.ctl, 'phase_3', s.pipe);
  resetBossFight(s.world, s.ctl);
  assert.equal(isPhaseTransition(s.ctl), false);
  assert.equal(s.ctl.current, 'phase_2');
  assert.equal(s.boss.invulnerable, false);
});
