// game/field.ts
// MAIN MAP session. One 100 x 100 field that contains the test sites AND the boss
// court. The boss is DORMANT until the player steps into the court (trigger); leaving
// the court resets the fight. All combat goes through the same pure engine pipeline.
// No DOM here — the browser entry point drives it, tests run it in Node.

import { createDefinitionSet, type DefinitionSet } from '../engine/core/definitions.js';
import { createRNG } from '../engine/core/rng.js';
import { createCombatPipeline } from '../engine/core/combat.js';
import type { CombatPipeline } from '../engine/core/combat-contracts.js';
import { createWorld, addActor, type World } from '../engine/sim/world.js';
import { createActor, isAlive, type Actor } from '../engine/sim/actor.js';
import { createSimulation, stepFixed, enqueueCommands, FIXED_STEP_MS, type Simulation } from '../engine/sim/simulation.js';
import { createBossController, tickBoss, bossStage, resetBossFight, isBossStaggered, isPunishWindow, type BossController } from '../engine/sim/boss.js';
import { tickSummons, clearSummons, ensureSummonRegistry, spawnSummons } from '../engine/sim/summons.js';
import { tickPulls, tickKnockbacks } from '../engine/sim/pulls.js';
import { statusApplyEvent, damageEvent } from '../engine/core/events.js';
import { damageTakenMultiplier } from '../engine/core/status.js';
import { dist } from '../engine/core/math.js';
import type { InputCommand } from '../engine/sim/input.js';
import {
  FIELD_ARENA,
  FIELD_PLAYER,
  FIELD_PLAYER_START,
  FIELD_DUMMY,
  FIELD_DUMMY_POSITIONS,
  FIELD_BOSS,
  FIELD_BOSS_POS,
  FIELD_ABILITIES,
  FIELD_STATUSES,
  FIELD_PATTERNS,
  FIELD_SUMMONS,
  FIELD_PHASE_TRIGGERS,
  FIELD_PHASE_TRANSITION_MS,
  FIELD_RECOVERY_SCALE,
  FIELD_ZONES,
  FIELD_PLAYER_ATTACK_RANGE,
  FIELD_SLASH_COOLDOWN_MS,
  FIELD_LAVA_SPEC,
  BOSS_COURT,
  FIELD_STAGGER_HITS,
  FIELD_PERFECT_DODGE_WINDOW_MS,
  bossCourtObstacles,
  isInBossCourt,
  inRect,
  type FieldZoneDef,
} from './content/field.js';
import { rollArenaModifier } from './content/arena-modifiers.js';

export interface FieldSession {
  defs: DefinitionSet;
  world: World;
  pipe: CombatPipeline;
  sim: Simulation;
  player: Actor;
  /** Dummies + boss (everything the auto-attack may hit). */
  targets: Actor[];
  boss: Actor;
  ctl: BossController;
  zones: FieldZoneDef[];
  /** Per-zone re-apply timers (index-aligned with zones). */
  zoneTimers: number[];
  attackCooldownMs: number;
  /** Fight state: `armed` = the player is inside the court and the boss is awake. */
  fight: {
    armed: boolean;
    /** true for one step after a reset happened (view feedback). */
    justReset: boolean;
    /** Arena modifier rolled for this fight (null = none). */
    modifierId: string | null;
    modifierLabel: string;
    /** True once the phase-3 lava ring has been laid this fight. */
    lavaLaid: boolean;
  };
  /** Perfect-dodge (Q8) and stagger (Q8) bookkeeping. */
  dodge: { punishHits: number; lastStaggerCheckMs: number; staggerRecoveryCut: boolean; bossHpSeen: number; wasInDanger: boolean; leftDangerAtMs: number };
  flags: { playerDead: boolean; bossDead: boolean; won: boolean };
}

export function createField(): FieldSession {
  const defs = createDefinitionSet();
  for (const s of FIELD_STATUSES) defs.statuses.register(s);
  for (const a of FIELD_ABILITIES) defs.abilities.register(a);
  defs.actors.register(FIELD_PLAYER);
  defs.actors.register(FIELD_DUMMY);
  defs.actors.register(FIELD_BOSS);
  for (const sd of FIELD_SUMMONS) defs.actors.register(sd);
  for (const p of FIELD_PATTERNS) defs.bossPatterns.register(p);
  const errs = defs.validateReferences();
  if (errs.length) throw new Error(`field definitions invalid: ${errs.join('; ')}`);

  const world = createWorld({ seed: 20261230, bounds: FIELD_ARENA, obstacles: bossCourtObstacles() });
  const player = createActor({ id: 'player', def: FIELD_PLAYER, pos: { ...FIELD_PLAYER_START } });
  addActor(world, player);

  const targets: Actor[] = [];
  FIELD_DUMMY_POSITIONS.forEach((p, i) => {
    const d = createActor({ id: `dummy_${i}`, def: FIELD_DUMMY, pos: { ...p } });
    addActor(world, d);
    targets.push(d);
  });
  const boss = createActor({ id: 'boss', def: FIELD_BOSS, pos: { ...FIELD_BOSS_POS } });
  addActor(world, boss);
  targets.push(boss);

  const modifier = rollArenaModifier(createRNG(20261230 ^ 0x5eed));
  const pipe = createCombatPipeline({
    definitions: defs,
    damageMultiplier: (c) => modifier?.elementMultipliers?.[c.element ?? 'none'] ?? 1,
  });
  ensureSummonRegistry(world);
  const sim = createSimulation(world, pipe);
  const ctl = createBossController(world, {
    bossId: 'boss',
    defs,
    phaseTriggers: FIELD_PHASE_TRIGGERS,
    phaseTransitionMs: FIELD_PHASE_TRANSITION_MS,
    parallelThreats: true,
    echoEverySecondCast: modifier?.echo === true,
    recoveryScaleByPhase: FIELD_RECOVERY_SCALE,
  });

  if (modifier?.slippery) world.slippery = true;
  return {
    defs,
    world,
    pipe,
    sim,
    player,
    targets,
    boss,
    ctl,
    zones: FIELD_ZONES,
    zoneTimers: FIELD_ZONES.map(() => 0),
    attackCooldownMs: 0,
    fight: {
      armed: false,
      justReset: false,
      modifierId: modifier?.id ?? null,
      modifierLabel: modifier?.label ?? '',
      lavaLaid: false,
    },
    dodge: { punishHits: 0, lastStaggerCheckMs: -1, staggerRecoveryCut: false, bossHpSeen: FIELD_BOSS.maxHp, wasInDanger: false, leftDangerAtMs: 0 },
    flags: { playerDead: false, bossDead: false, won: false },
  };
}

/** Zone triggers: standing in a hazard field applies its status through the SAME
 *  statusApply event path. Purely data-driven. */
function tickZones(s: FieldSession, dtMs: number): void {
  for (let i = 0; i < s.zones.length; i++) {
    const z = s.zones[i];
    if (z.kind !== 'status' || !z.statusId) continue;
    const inside = inRect(s.player.pos.x, s.player.pos.y, z.rect);
    s.zoneTimers[i] = Math.max(0, s.zoneTimers[i] - dtMs);
    if (inside && s.zoneTimers[i] <= 0) {
      s.pipe.resolveEvent(s.world, statusApplyEvent({ sourceId: z.id, targetId: 'player', statusId: z.statusId, abilityId: z.id }));
      s.zoneTimers[i] = z.applyEveryMs ?? 700;
    }
  }
}

/** Auto-attack: slashes the nearest living target within reach. The boss is only a
 *  valid target while the fight is armed (a dormant boss is scenery). Summoned
 *  minions (enemy-team actors spawned during the fight) are valid targets too. */
function autoAttack(s: FieldSession): boolean {
  if (s.attackCooldownMs > 0) return false;
  const ability = s.defs.abilities.get('slash');
  let best: Actor | null = null;
  let bestD = Infinity;
  const pool: Actor[] = [...s.targets];
  if (s.fight.armed && s.world.summons) {
    for (const inst of s.world.summons.byId.values()) {
      const a = s.world.actors.get(inst.id);
      if (a) pool.push(a);
    }
  }
  for (const t of pool) {
    if (!isAlive(t)) continue;
    if (t === s.boss && !s.fight.armed) continue;
    const d = dist(s.player.pos, t.pos);
    if (d <= FIELD_PLAYER_ATTACK_RANGE + s.player.radius + t.radius && d < bestD) {
      best = t;
      bestD = d;
    }
  }
  if (!best) return false;
  s.pipe.resolveEvent(
    s.world,
    damageEvent({
      sourceId: 'player',
      targetId: best.id,
      damageType: ability.damageType,
      element: ability.element,
      amount: ability.baseAmount,
      abilityId: ability.id,
    }),
  );
  s.attackCooldownMs = FIELD_SLASH_COOLDOWN_MS;
  return true;
}

/** Trigger: entering the court arms the fight; leaving it resets the boss (leash). */
function tickTrigger(s: FieldSession): void {
  s.fight.justReset = false;
  if (!isAlive(s.boss)) return;
  const inside = isInBossCourt(s.player.pos.x, s.player.pos.y);
  if (inside && !s.fight.armed) {
    s.fight.armed = true;
  } else if (!inside && s.fight.armed) {
    // Leash: the player stepped out — the boss forgets the fight and goes dormant.
    s.fight.armed = false;
    s.fight.justReset = true;
    s.fight.lavaLaid = false;
    s.dodge.punishHits = 0;
    s.dodge.staggerRecoveryCut = false;
    s.dodge.wasInDanger = false;
    s.dodge.leftDangerAtMs = 0;
    resetBossFight(s.world, s.ctl);
  }
}


/** Point-in-danger test for a telegraphing attack (mirrors the detonation shapes). */
function pointInDangerZone(
  s: FieldSession,
  shape: { shape: string; radius?: number; length?: number; width?: number; angleDeg?: number } | undefined,
  atk: { origin: { x: number; y: number }; aimDeg: number },
): boolean {
  const p = s.player.pos;
  if (!shape) return false;
  const r = s.player.radius;
  if (shape.shape === 'circle') {
    return dist(p, atk.origin) <= (shape.radius ?? 0) + r;
  }
  if (shape.shape === 'cone') {
    const d = dist(p, atk.origin);
    if (d > (shape.radius ?? 0) + r) return false;
    if (d < 1e-9) return true;
    const a = (atk.aimDeg * Math.PI) / 180;
    const ang = Math.atan2(p.y - atk.origin.y, p.x - atk.origin.x);
    const half = ((shape.angleDeg ?? 90) * Math.PI) / 360;
    let diff = Math.abs(ang - a) % (Math.PI * 2);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    return diff <= half + r / Math.max(1, d);
  }
  if (shape.shape === 'line') {
    const a = (atk.aimDeg * Math.PI) / 180;
    const dx = p.x - atk.origin.x;
    const dy = p.y - atk.origin.y;
    const along = dx * Math.cos(a) + dy * Math.sin(a);
    const side = -dx * Math.sin(a) + dy * Math.cos(a);
    return along >= -r && along <= (shape.length ?? 0) + r && Math.abs(side) <= (shape.width ?? 0) / 2 + r;
  }
  return false;
}

/**
 * Perfect dodge (Q8) + stagger (Q8), called every step:
 * - Perfect dodge: leaving the active telegraph shape within
 *   FIELD_PERFECT_DODGE_WINDOW_MS before detonation awards `adrenaline`
 *   (+30% speed for 2 s) and refunds the attack cooldown.
 * - Stagger: hits landed on the boss during its punish window count up; at
 *   FIELD_STAGGER_HITS the boss is stunned (`staggered`: speed 0, +50% damage
 *   taken) for 1 s and its next recovery runs 25% faster. A second stagger in
 *   the same punish window shortens the following transition further.
 */
function tickStaggerAndDodge(s: FieldSession): void {
  const now = s.world.timeMs;
  // ---- Perfect dodge ----
  const attacks = [s.ctl.attack, s.ctl.backgroundAttack].filter((a) => a !== null);
  let inDangerNow = false;
  let soonestMs = Infinity;
  for (const atk of attacks) {
    if (atk.stage !== 'telegraph') continue;
    const pattern = s.defs.bossPatterns.tryGet(atk.patternId);
    if (!pattern) continue;
    const beat = pattern.stages?.[atk.stageIndex];
    const shape = beat?.dangerArea ?? pattern.dangerArea;
    const teleMs = beat?.telegraphMs ?? pattern.telegraphMs ?? 0;
    if (pointInDangerZone(s, shape as never, atk)) {
      inDangerNow = true;
      const remaining = teleMs - atk.stageElapsedMs;
      if (remaining < soonestMs) soonestMs = remaining;
    }
  }
  if (inDangerNow) {
    s.dodge.wasInDanger = true;
    s.dodge.leftDangerAtMs = 0;
  } else if (s.dodge.wasInDanger) {
    // Just left while a telegraph is live: perfect only if it is about to hit.
    // (The player is outside EVERY shape now, so `soonestMs` above is Infinity;
    // measure the remaining telegraph time directly from the live attacks.)
    let liveRemaining = Infinity;
    for (const atk of attacks) {
      if (atk.stage !== 'telegraph') continue;
      const pattern = s.defs.bossPatterns.tryGet(atk.patternId);
      if (!pattern) continue;
      const beat = pattern.stages?.[atk.stageIndex];
      const teleMs = beat?.telegraphMs ?? pattern.telegraphMs ?? 0;
      liveRemaining = Math.min(liveRemaining, teleMs - atk.stageElapsedMs);
    }
    const soon = liveRemaining !== Infinity ? liveRemaining : soonestMs;
    if (soon <= FIELD_PERFECT_DODGE_WINDOW_MS) {
      s.pipe.resolveEvent(s.world, statusApplyEvent({ sourceId: 'player', targetId: 'player', statusId: 'adrenaline', abilityId: 'slash' }));
      s.attackCooldownMs = 0;
    }
    s.dodge.wasInDanger = false;
    s.dodge.leftDangerAtMs = 0;
  }

  // ---- Stagger ----
  if (s.fight.armed && isAlive(s.boss) && isAlive(s.player)) {
    const staggered = isBossStaggered(s.world, s.ctl);
    if (!isPunishWindow(s.ctl) && !staggered) {
      s.dodge.punishHits = 0;
      s.dodge.staggerRecoveryCut = false;
    }
    if (s.boss.hp < s.dodge.bossHpSeen) {
      if (isPunishWindow(s.ctl) || staggered) {
        s.dodge.punishHits += 1;
        if (s.dodge.punishHits >= FIELD_STAGGER_HITS && !staggered) {
          s.pipe.resolveEvent(s.world, statusApplyEvent({ sourceId: 'player', targetId: 'boss', statusId: 'staggered', abilityId: 'slash' }));
          s.ctl.attack = null;
          s.ctl.backgroundAttack = null;
          s.dodge.punishHits = 0;
          s.ctl.recoveryCut = s.dodge.staggerRecoveryCut ? 0.5625 : 0.75;
          s.dodge.staggerRecoveryCut = true;
        }
      }
    }
    s.dodge.bossHpSeen = s.boss.hp;
  }
}

export function stepField(s: FieldSession, commands: readonly InputCommand[]): void {
  enqueueCommands(s.sim, commands);
  stepFixed(s.sim, FIXED_STEP_MS);
  // Forced displacement (hooks/drags): resolved right after the movement step so the
  // player's own input loses to the drag and walls still stop it (resolveMove inside).
  tickPulls(s.world, FIXED_STEP_MS);
  tickKnockbacks(s.world, FIXED_STEP_MS);
  if (s.attackCooldownMs > 0) s.attackCooldownMs -= FIXED_STEP_MS;
  if (isAlive(s.player)) {
    tickZones(s, FIXED_STEP_MS);
    tickTrigger(s);
    autoAttack(s);
    if (s.fight.armed && isAlive(s.boss)) {
      tickBoss(s.world, s.ctl, FIXED_STEP_MS, s.pipe);
    }
    tickStaggerAndDodge(s);
    if (s.fight.armed && s.ctl.current === 'phase_3' && !s.fight.lavaLaid) {
      // Shrunken phase-3 arena (Q5): a lava ring burns the outer court floor;
      // the middle rectangle stays walkable. Removed on reset (leash).
      spawnSummons(
        s.world,
        s.defs,
        s.pipe,
        { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y },
        'boss',
        [FIELD_LAVA_SPEC],
      );
      s.fight.lavaLaid = true;
    }
    // Summons tick every step while the fight is armed; on disengage (leash) they
    // are removed by resetBossFight (clearSummons).
    if (s.fight.armed) tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  }
  s.flags.playerDead = !isAlive(s.player);
  s.flags.bossDead = !isAlive(s.boss);
  s.flags.won = s.flags.bossDead && !s.flags.playerDead;
}

export { bossStage };
