// game/field.ts
// MAIN MAP session. One 100 x 100 field that contains the test sites AND the boss
// court. The boss is DORMANT until the player steps into the court (trigger); leaving
// the court resets the fight. All combat goes through the same pure engine pipeline.
// No DOM here — the browser entry point drives it, tests run it in Node.

import { createDefinitionSet, type DefinitionSet } from '../engine/core/definitions.js';
import { createCombatPipeline } from '../engine/core/combat.js';
import type { CombatPipeline } from '../engine/core/combat-contracts.js';
import { createWorld, addActor, type World } from '../engine/sim/world.js';
import { createActor, isAlive, type Actor } from '../engine/sim/actor.js';
import { createSimulation, stepFixed, enqueueCommands, FIXED_STEP_MS, type Simulation } from '../engine/sim/simulation.js';
import { createBossController, tickBoss, bossStage, resetBossFight, type BossController } from '../engine/sim/boss.js';
import { tickSummons, clearSummons, ensureSummonRegistry } from '../engine/sim/summons.js';
import { tickPulls } from '../engine/sim/pulls.js';
import { statusApplyEvent, damageEvent } from '../engine/core/events.js';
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
  bossCourtObstacles,
  isInBossCourt,
  inRect,
  type FieldZoneDef,
} from './content/field.js';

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
  fight: { armed: boolean; /** true for one step after a reset happened (view feedback). */ justReset: boolean };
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

  const pipe = createCombatPipeline({ definitions: defs });
  ensureSummonRegistry(world);
  const sim = createSimulation(world, pipe);
  const ctl = createBossController(world, {
    bossId: 'boss',
    defs,
    phaseTriggers: FIELD_PHASE_TRIGGERS,
    phaseTransitionMs: FIELD_PHASE_TRANSITION_MS,
    parallelThreats: true,
    recoveryScaleByPhase: FIELD_RECOVERY_SCALE,
  });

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
    fight: { armed: false, justReset: false },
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
    resetBossFight(s.world, s.ctl);
  }
}

export function stepField(s: FieldSession, commands: readonly InputCommand[]): void {
  enqueueCommands(s.sim, commands);
  stepFixed(s.sim, FIXED_STEP_MS);
  // Forced displacement (hooks/drags): resolved right after the movement step so the
  // player's own input loses to the drag and walls still stop it (resolveMove inside).
  tickPulls(s.world, FIXED_STEP_MS);
  if (s.attackCooldownMs > 0) s.attackCooldownMs -= FIXED_STEP_MS;
  if (isAlive(s.player)) {
    tickZones(s, FIXED_STEP_MS);
    tickTrigger(s);
    autoAttack(s);
    if (s.fight.armed && isAlive(s.boss)) {
      tickBoss(s.world, s.ctl, FIXED_STEP_MS, s.pipe);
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
