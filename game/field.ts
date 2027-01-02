// game/field.ts
// MAIN MAP session. One 100 x 100 field that contains the test sites AND the boss
// court. The boss is DORMANT until the player steps into the court (trigger); leaving
// the court resets the fight. All combat goes through the same pure engine pipeline.
// No DOM here — the browser entry point drives it, tests run it in Node.

import { createDefinitionSet, type DefinitionSet } from '../engine/core/definitions.js';
import { createRNG } from '../engine/core/rng.js';
import { createCombatPipeline } from '../engine/core/combat.js';
import type { CombatPipeline } from '../engine/core/combat-contracts.js';
import { createWorld, addActor, type Bounds, type World } from '../engine/sim/world.js';
import { createActor, isAlive, type Actor } from '../engine/sim/actor.js';
import { createSimulation, stepFixed, enqueueCommands, FIXED_STEP_MS, type Simulation } from '../engine/sim/simulation.js';
import { activeAttacks, createBossController, tickBoss, bossStage, resetBossFight, isInDanger, patternBeats, beatSpinElapsed, type BossController } from '../engine/sim/boss.js';
import { tickEnemyAbilityAI } from '../engine/sim/enemy-abilities.js';
import { installBaseKitPipelineHooks } from '../engine/sim/base-kits.js';
import { instrumentBossStagger } from '../engine/sim/stagger.js';
import { pruneRemovedTargets, tickEnemyEncounterAI } from '../engine/sim/encounter.js';
import { tickSummons, clearSummons, ensureSummonRegistry, spawnSummons } from '../engine/sim/summons.js';
import { tickEnemyMovement } from '../engine/sim/enemy-movement.js';
import { resetHeroEncounterState } from '../engine/sim/hero-passives.js';
import { tickPulls, tickKnockbacks } from '../engine/sim/pulls.js';
import { isDodgeActive } from '../engine/sim/dodge.js';
import { automaticAbilityTarget } from '../engine/sim/abilities.js';
import { resolveHeroAbilityDef } from '../engine/sim/hero-elements.js';
import { statusApplyEvent, statusRemoveEvent } from '../engine/core/events.js';
import { dist } from '../engine/core/math.js';
import type { InputCommand } from '../engine/sim/input.js';
import {
  autoCastArcBolt,
  autoCastHeroBasic,
  autoCastSlash,
  heroBasicAbilityId,
  refundSlashAutoCast,
  syncSlashAutoCastCooldown,
} from './auto-cast.js';
import { FIELD_HERO_ABILITIES } from './content/hero-abilities.js';
import { HERO_BASIC_ABILITIES, HERO_BASIC_PROJECTILES } from './content/hero-basic-abilities.js';
import {
  HERO_ELEMENT_ABILITIES,
  HERO_ELEMENT_PROJECTILES,
  HERO_ELEMENT_STATUSES,
} from './content/hero-elements.js';
import {
  HERO_WARRIOR_ABILITIES,
  HERO_WARRIOR_PROJECTILES,
  HERO_WARRIOR_STATUSES,
} from './content/hero-warriors.js';
import {
  HERO_LIGHT_ABILITIES,
  HERO_LIGHT_PROJECTILES,
  HERO_LIGHT_STATUSES,
} from './content/hero-mage-light.js';
import { HERO_ACTOR_DEFS, HERO_ALL_ABILITY_DEFINITIONS, HERO_KITS } from './content/hero-kits.js';
import {
  HERO_BASE_CLASS_ABILITIES,
  HERO_BASE_CLASS_ABILITY_BINDINGS,
  HERO_BASE_CLASS_STATUSES,
  HERO_BASE_KITS,
} from './content/hero-base-kits.js';
import {
  FIELD_ARENA,
  FIELD_PLAYER,
  FIELD_PLAYER_START,
  FIELD_DUMMY,
  FIELD_DUMMY_POSITIONS,
  FIELD_BOSS,
  FIELD_ELITE,
  FIELD_BOSS_POS,
  FIELD_ABILITIES,
  FIELD_PROJECTILES,
  FIELD_STATUSES,
  FIELD_PATTERNS,
  FIELD_SUMMONS,
  FIELD_BOSS_CONTROLLER_SETTINGS,
  FIELD_ELITE_CONTROLLER_SETTINGS,
  FIELD_ZONES,
  FIELD_PLAYER_ATTACK_RANGE,
  FIELD_PLAYER_RANGED_RANGE,
  FIELD_LAVA_SPEC,
  BOSS_COURT,
  BOSS_ARENA_SPAWN,
  FIELD_PERFECT_DODGE_WINDOW_MS,
  bossCourtObstacles,
  isInBossCourt,
  inRect,
  type FieldZoneDef,
} from './content/field.js';
import { rollArenaModifier } from './content/arena-modifiers.js';
import { SKILL_CATALOG, SKILL_PROGRESSIONS, SKILL_SYNERGIES } from './content/skills.js';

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
  /** Content-opt-in automatic ranged vertical slice; legacy field defaults to melee. */
  rangedAutoAttack: boolean;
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
  dodge: { wasInDanger: boolean };
  flags: { playerDead: boolean; bossDead: boolean; won: boolean };
}

export interface FieldOptions {
  /** Reuse a player transferred from another scene. The actor id must be `player`. */
  player?: Actor;
  /** The legacy field includes its test sites by default; boss-arena scenes disable them. */
  includeTestSites?: boolean;
  /** Q10: use the elite actor and a fixed pattern pool without boss phase transitions. */
  elite?: boolean;
  bounds?: Bounds;
  spawn?: { x: number; y: number };
  obstacles?: World['obstacles'];
  /** Enable automatic arc_bolt fallback for this field (used by the manual vertical slice/tests). */
  rangedAutoAttack?: boolean;
}

function registerTransferredPlayerDefinition(defs: DefinitionSet, player: Actor | undefined): void {
  if (!player?.defId || defs.actors.has(player.defId)) return;
  // A map hero keeps its original defId when transferred to a field. Register
  // the same explicit player allow-list under that id instead of leaving the
  // actor definition missing and accidentally exposing the shared boss pool.
  defs.actors.register({ ...FIELD_PLAYER, id: player.defId });
}

export function createField(options: FieldOptions = {}): FieldSession {
  const elite = options.elite === true;
  const controlledId = elite ? 'elite' : 'boss';
  const defs = createDefinitionSet();
  for (const s of [...FIELD_STATUSES, ...HERO_ELEMENT_STATUSES, ...HERO_WARRIOR_STATUSES, ...HERO_LIGHT_STATUSES, ...HERO_BASE_CLASS_STATUSES]) defs.statuses.register(s);
  for (const a of [...FIELD_ABILITIES, ...HERO_BASIC_ABILITIES]) defs.abilities.register(a);
  for (const a of [...HERO_ELEMENT_ABILITIES, ...HERO_WARRIOR_ABILITIES, ...HERO_LIGHT_ABILITIES, ...HERO_BASE_CLASS_ABILITIES]) defs.heroCombatAbilities.register(a);
  for (const projectile of [...FIELD_PROJECTILES, ...HERO_BASIC_PROJECTILES, ...HERO_ELEMENT_PROJECTILES, ...HERO_WARRIOR_PROJECTILES, ...HERO_LIGHT_PROJECTILES]) {
    defs.projectiles.register(projectile);
  }
  for (const skill of SKILL_PROGRESSIONS) defs.skills.register(skill);
  for (const synergy of SKILL_SYNERGIES) defs.synergies.register(synergy);
  for (const entry of SKILL_CATALOG) defs.abilityCatalog.register(entry);
  defs.heroKits = HERO_KITS;
  defs.baseHeroKits = HERO_BASE_KITS;
  defs.heroAbilities = [...FIELD_HERO_ABILITIES, ...HERO_ALL_ABILITY_DEFINITIONS, ...HERO_BASE_CLASS_ABILITY_BINDINGS];
  defs.actors.register(FIELD_PLAYER);
  defs.actors.register(FIELD_DUMMY);
  defs.actors.register(elite ? FIELD_ELITE : FIELD_BOSS);
  for (const sd of FIELD_SUMMONS) defs.actors.register(sd);
  for (const actor of HERO_ACTOR_DEFS) defs.actors.register(actor);
  registerTransferredPlayerDefinition(defs, options.player);
  // The elite controller ignores phase eligibility and reuses this complete catalog.
  for (const p of FIELD_PATTERNS) defs.bossPatterns.register(p);
  const errs = defs.validateReferences();
  for (const zone of FIELD_ZONES) {
    const statusIds = [zone.statusId, ...(zone.removesStatusIds ?? [])].filter((id): id is string => id !== undefined);
    for (const statusId of statusIds) {
      if (!defs.statuses.has(statusId)) errs.push(`field zone '${zone.id}' references missing status '${statusId}'`);
    }
  }
  if (errs.length) throw new Error(`field definitions invalid: ${errs.join('; ')}`);

  const world = createWorld({
    seed: 20261230,
    bounds: options.bounds ?? FIELD_ARENA,
    obstacles: options.obstacles ?? bossCourtObstacles(),
  });
  const player = options.player ?? createActor({
    id: 'player',
    def: FIELD_PLAYER,
    pos: options.spawn ?? FIELD_PLAYER_START,
  });
  addActor(world, player);

  const targets: Actor[] = [];
  if (options.includeTestSites !== false) {
    FIELD_DUMMY_POSITIONS.forEach((p, i) => {
      const d = createActor({ id: `dummy_${i}`, def: FIELD_DUMMY, pos: { ...p } });
      addActor(world, d);
      targets.push(d);
    });
  }
  const boss = createActor({
    id: controlledId,
    def: elite ? FIELD_ELITE : FIELD_BOSS,
    pos: { ...FIELD_BOSS_POS },
  });
  addActor(world, boss);
  targets.push(boss);

  // Arena modifiers and phase-3 floor rules belong to the legacy boss fight, not Q10.
  const modifier = elite ? null : rollArenaModifier(createRNG(20261230 ^ 0x5eed));
  const pipe = createCombatPipeline({
    definitions: defs,
    damageMultiplier: (c) => modifier?.elementMultipliers?.[c.element ?? 'none'] ?? 1,
  });
  installBaseKitPipelineHooks(pipe);
  ensureSummonRegistry(world);
  const sim = createSimulation(world, pipe);
  const controllerSettings = elite ? FIELD_ELITE_CONTROLLER_SETTINGS : FIELD_BOSS_CONTROLLER_SETTINGS;
  const ctl = createBossController(world, {
    ...controllerSettings,
    bossId: controlledId,
    defs,
    fixedPhase: elite ? 'phase_1' : undefined,
    echoEverySecondCast: elite ? false : modifier?.echo === true,
  });
  instrumentBossStagger(pipe, () => [ctl]);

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
    zones: options.includeTestSites === false ? [] : FIELD_ZONES,
    zoneTimers: options.includeTestSites === false ? [] : FIELD_ZONES.map(() => 0),
    attackCooldownMs: 0,
    rangedAutoAttack: options.rangedAutoAttack === true,
    fight: {
      armed: false,
      justReset: false,
      modifierId: modifier?.id ?? null,
      modifierLabel: modifier?.label ?? '',
      lavaLaid: false,
    },
    dodge: { wasInDanger: false },
    flags: { playerDead: false, bossDead: false, won: false },
  };
}

/**
 * Dedicated legacy boss-arena session. It keeps the original court, boss AI,
 * patterns, phases, summons and leash rules, but omits the old test-site zones.
 */
export function createBossArena(player?: Actor): FieldSession {
  return createField({ player, includeTestSites: false, spawn: BOSS_ARENA_SPAWN });
}

/**
 * Q10 arena: the same court, controller, telegraphs, summons and pattern catalog,
 * but the elite actor has no phase and no boss phase transitions or arena modifiers.
 */
export function createEliteArena(player?: Actor): FieldSession {
  return createField({ player, includeTestSites: false, elite: true, spawn: BOSS_ARENA_SPAWN });
}

/** Zone triggers: standing in a hazard field applies its status through the SAME
 *  statusApply event path. Purely data-driven. */
function tickZones(s: FieldSession, dtMs: number): void {
  for (let i = 0; i < s.zones.length; i++) {
    const z = s.zones[i];
    if (z.kind !== 'status' || !z.statusId) continue;
    const inside = inRect(s.player.pos.x, s.player.pos.y, z.rect);
    s.zoneTimers[i] = Math.max(0, s.zoneTimers[i] - dtMs);
    if (!inside) {
      // Match scene zones: re-entering always gets an immediate effect, even when
      // the player crosses between opposing fields faster than applyEveryMs.
      s.zoneTimers[i] = 0;
      continue;
    }
    if (s.zoneTimers[i] <= 0) {
      for (const statusId of z.removesStatusIds ?? []) {
        s.pipe.resolveEvent(s.world, statusRemoveEvent({ sourceId: z.id, targetId: 'player', statusId }));
      }
      s.pipe.resolveEvent(s.world, statusApplyEvent({ sourceId: z.id, targetId: 'player', statusId: z.statusId, abilityId: z.id }));
      s.zoneTimers[i] = z.applyEveryMs ?? 700;
    }
  }
}

function opposingFieldTarget(s: FieldSession, candidate: Actor): boolean {
  return candidate.team !== 'neutral' && candidate.team !== s.player.team;
}

/** One canonical, opposing scene pool for both hero scheduling and basic attacks. */
function fieldTargetPool(s: FieldSession, bossEligible = s.fight.armed): Actor[] {
  const pool = new Map<string, Actor>();
  for (const candidate of s.targets) {
    if (opposingFieldTarget(s, candidate) && s.world.actors.get(candidate.id) === candidate) {
      pool.set(candidate.id, candidate);
    }
  }
  if (s.fight.armed && s.world.summons) {
    for (const instance of s.world.summons.byId.values()) {
      const candidate = s.world.actors.get(instance.id);
      if (candidate && opposingFieldTarget(s, candidate)) pool.set(candidate.id, candidate);
    }
  }
  return [...pool.values()].filter((candidate) => candidate !== s.boss || bossEligible);
}

/** Automatic melee first; content-opted-in scenes fall back to automatic arc_bolt.
 * Both paths use requestAutoCast and their own runtime cooldowns. No ability button,
 * hotkey, or touch ability control is introduced. */
function autoAttack(s: FieldSession): boolean {
  const autoCast = {
    world: s.world,
    defs: s.defs,
    pipe: s.pipe,
    player: s.player,
    attackCooldownMs: s.attackCooldownMs,
  };
  const targetPool = fieldTargetPool(s);
  const closer = (candidate: Actor, best: Actor | null, distance: number, bestDistance: number): boolean =>
    distance < bestDistance - 1e-9 || (best !== null && Math.abs(distance - bestDistance) <= 1e-9 && candidate.id < best.id);

  const heroAbilityId = heroBasicAbilityId(s.player);
  if (heroAbilityId) {
    const definition = resolveHeroAbilityDef(s.defs, s.player, heroAbilityId);
    if (!definition) return false;
    const candidates = targetPool;
    const targetIds = candidates.map((candidate) => candidate.id);
    // Keep selection and execution on the same canonical ability contract. In
    // particular, cover and the authored range are checked before choosing the
    // primary target rather than after an automatic request has been rejected.
    const selected = automaticAbilityTarget(s.world, s.player, definition, undefined, targetIds);
    const target = selected?.target;
    if (!target) return false;
    const accepted = autoCastHeroBasic(autoCast, target.id, targetIds);
    s.attackCooldownMs = autoCast.attackCooldownMs;
    return accepted;
  }

  s.attackCooldownMs = syncSlashAutoCastCooldown(autoCast);
  let melee: Actor | null = null;
  let ranged: Actor | null = null;
  let meleeDistance = Infinity;
  let rangedDistance = Infinity;
  for (const t of targetPool) {
    if (!isAlive(t)) continue;
    const d = dist(s.player.pos, t.pos);
    if (d <= FIELD_PLAYER_ATTACK_RANGE + s.player.radius + t.radius && closer(t, melee, d, meleeDistance)) {
      melee = t;
      meleeDistance = d;
    }
    if (s.rangedAutoAttack && d <= FIELD_PLAYER_RANGED_RANGE + t.radius && closer(t, ranged, d, rangedDistance)) {
      ranged = t;
      rangedDistance = d;
    }
  }
  if (melee) {
    if (s.attackCooldownMs > 0) return false;
    const accepted = autoCastSlash(autoCast, melee.id, targetPool.map((candidate) => candidate.id));
    s.attackCooldownMs = autoCast.attackCooldownMs;
    return accepted;
  }
  return s.rangedAutoAttack && ranged !== null
    ? autoCastArcBolt(autoCast, ranged.id, targetPool.map((candidate) => candidate.id))
    : false;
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
    resetHeroEncounterState(s.player);
    s.fight.justReset = true;
    s.fight.lavaLaid = false;
    s.dodge.wasInDanger = false;
    resetBossFight(s.world, s.ctl, s.pipe);
  }
}


/**
 * Perfect dodge (Q8), called every step: leaving the active telegraph shape
 * within FIELD_PERFECT_DODGE_WINDOW_MS before detonation awards `adrenaline`
 * (+30% speed for 2 s) and refunds the attack cooldown.
 * (Boss stagger was tried here and postponed: it returns with the abilities
 * engine — see PolyDungeon_PLAN.md.)
 */
function tickPerfectDodge(s: FieldSession): void {
  const attacks = [s.ctl.attack, s.ctl.backgroundAttack].filter((a) => a !== null);
  let inDangerNow = false;
  for (const atk of attacks) {
    if (atk.stage !== 'telegraph') continue;
    const pattern = s.defs.bossPatterns.tryGet(atk.patternId);
    if (!pattern) continue;
    const beats = patternBeats(pattern);
    const beat = beats[Math.max(0, Math.min(beats.length - 1, atk.stageIndex))];
    if (!beat) continue;
    const elapsed = beatSpinElapsed(beat, atk.stage, atk.stageElapsedMs);
    if (isInDanger(s.player.pos, atk.origin, pattern, atk.aimDeg, atk.stageIndex, elapsed, atk.spawnedSafe ?? [], s.player.radius)) {
      inDangerNow = true;
      break;
    }
  }
  if (inDangerNow) {
    s.dodge.wasInDanger = true;
    return;
  }
  if (!s.dodge.wasInDanger) return;
  // Just left while a telegraph is (still) live: perfect only if it is about
  // to detonate — measure the remaining telegraph time from the live attacks.
  let liveRemaining = Infinity;
  for (const atk of attacks) {
    if (atk.stage !== 'telegraph') continue;
    const pattern = s.defs.bossPatterns.tryGet(atk.patternId);
    if (!pattern) continue;
    const beats = patternBeats(pattern);
    const beat = beats[Math.max(0, Math.min(beats.length - 1, atk.stageIndex))];
    const teleMs = beat?.telegraphMs ?? 0;
    liveRemaining = Math.min(liveRemaining, teleMs - atk.stageElapsedMs);
  }
  if (liveRemaining <= FIELD_PERFECT_DODGE_WINDOW_MS) {
    s.pipe.resolveEvent(s.world, statusApplyEvent({ sourceId: 'player', targetId: 'player', statusId: 'adrenaline', abilityId: 'slash' }));
    refundSlashAutoCast(s.player);
    s.attackCooldownMs = 0;
  }
  s.dodge.wasInDanger = false;
}

export function stepField(s: FieldSession, commands: readonly InputCommand[]): void {
  // Hero scheduling runs inside stepFixed, before the scene's basic-attack adapter.
  // Capture the same eligible pool there, and keep a boss dormant if the player is
  // already outside the court even though the previous step had armed the fight.
  const bossEligible = s.fight.armed && isInBossCourt(s.player.pos.x, s.player.pos.y);
  s.sim.heroTargetPool = fieldTargetPool(s, bossEligible).map((candidate) => candidate.id);
  enqueueCommands(s.sim, commands);
  stepFixed(s.sim, FIXED_STEP_MS);
  // Forced displacement (hooks/drags): resolved right after the movement step so the
  // player's own input loses to the drag and walls still stop it (resolveMove inside).
  tickPulls(s.world, FIXED_STEP_MS);
  tickKnockbacks(s.world, FIXED_STEP_MS);
  if (s.attackCooldownMs > 0) s.attackCooldownMs = Math.max(0, s.attackCooldownMs - FIXED_STEP_MS);
  if (isAlive(s.player)) {
    tickZones(s, FIXED_STEP_MS);
    tickTrigger(s);
    pruneRemovedTargets(s.targets, s.world);
    autoAttack(s);
    // A button dodge must be evaluated before the boss resolves the telegraph:
    // otherwise an exit on the detonation step is misclassified. Preserve the
    // legacy Q8 ordering for ordinary movement and newly-started telegraphs.
    const dodgeInProgress = isDodgeActive(s.player, s.world.timeMs);
    if (dodgeInProgress) tickPerfectDodge(s);
    // Simple pursuit runs before the boss controller so a newly started telegraph
    // captures its origin after this step's movement. Bosses/elites pursue only while
    // armed and outside dangerous cast stages; recovery is the deliberate repositioning
    // window, and tickBoss keeps the other slot from starting a cast during it.
    // Ordinary enemies pursue in test sites.
    tickEnemyMovement(s.world, FIXED_STEP_MS, {
      canMove: (actor) => {
        if (actor !== s.boss) return true;
        if (!s.fight.armed || s.ctl.pendingPhase !== null || s.ctl.transition !== null) return false;
        const main = s.ctl.attack;
        const background = s.ctl.backgroundAttack;
        return (main === null || main.stage === 'recovery')
          && (background === null || background.stage === 'recovery');
      },
    });
    const busyAbilityActors = new Set<string>();
    if (s.fight.armed && isAlive(s.boss)) {
      tickBoss(s.world, s.ctl, FIXED_STEP_MS, s.pipe);
      if (activeAttacks(s.ctl).some((attack) => attack.stage !== 'recovery')) busyAbilityActors.add(s.boss.id);
    }
    const encounterSpawns = tickEnemyEncounterAI(s.world, s.defs, s.pipe, {
      allowSummons: s.fight.armed && isAlive(s.boss),
    });
    for (const actor of encounterSpawns) {
      if (!s.targets.includes(actor)) s.targets.push(actor);
    }
    pruneRemovedTargets(s.targets, s.world);
    tickEnemyAbilityAI(s.world, s.defs, s.pipe, { skipActorIds: busyAbilityActors });
    if (!dodgeInProgress) tickPerfectDodge(s);
    if (s.boss.kind === 'boss' && s.fight.armed && s.ctl.current === 'phase_3' && !s.fight.lavaLaid) {
      // Shrunken phase-3 arena (Q5): a lava ring burns the outer court floor;
      // the middle rectangle stays walkable. Removed on reset (leash).
      spawnSummons(
        s.world,
        s.defs,
        s.pipe,
        { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y },
        s.boss.id,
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
