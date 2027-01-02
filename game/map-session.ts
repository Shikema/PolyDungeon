// game/map-session.ts
// Replacement session for the directly authored 2.5D map. The old SceneCatalog and
// multi-scene WorldSession are not used here. Generic Actor/World, combat, AI, and
// FieldSession remain the gameplay layers; boss/elite arenas are retained directly.

import { createDefinitionSet, type ActorDef, type DefinitionSet } from '../engine/core/definitions.js';
import type { CombatPipeline } from '../engine/core/combat-contracts.js';
import { createCombatPipeline } from '../engine/core/combat.js';
import { damageEvent, statusApplyEvent, statusRemoveEvent } from '../engine/core/events.js';
import { dist } from '../engine/core/math.js';
import type { MapActorState, MapVec3 } from '../engine/core/map.js';
import type { InputCommand } from '../engine/sim/input.js';
import { createActor, isAlive, type Actor } from '../engine/sim/actor.js';
import { addActor, createWorld, removeActor, type World } from '../engine/sim/world.js';
import {
  addMapActor,
  createMap,
  isMapActorState,
  restoreMapActorState,
  type MapRuntime,
} from '../engine/sim/map.js';
import {
  createSimulation,
  enqueueCommands,
  FIXED_STEP_MS,
  stepMapFixed,
  type Simulation,
} from '../engine/sim/simulation.js';
import {
  activeAttacks,
  createBossController,
  tickBoss,
  type BossController,
  type CreateBossControllerOptions,
} from '../engine/sim/boss.js';
import { tickEnemyMovement } from '../engine/sim/enemy-movement.js';
import { instrumentBossStagger } from '../engine/sim/stagger.js';
import { tickEnemyAbilityAI } from '../engine/sim/enemy-abilities.js';
import { installBaseKitPipelineHooks } from '../engine/sim/base-kits.js';
import { pruneRemovedTargets, tickEnemyEncounterAI } from '../engine/sim/encounter.js';
import { clearKnockbacks, clearPulls, tickKnockbacks, tickPulls } from '../engine/sim/pulls.js';
import { ensureSummonRegistry, tickSummons } from '../engine/sim/summons.js';
import { clearProjectiles } from '../engine/sim/projectiles.js';
import { cancelDodge } from '../engine/sim/dodge.js';
import { automaticAbilityTarget } from '../engine/sim/abilities.js';
import { resolveHeroAbilityDef } from '../engine/sim/hero-elements.js';
import type { MapEvent } from '../engine/core/map.js';
import { invalidateActorGrid } from '../engine/sim/collision.js';
import {
  createChunkTerrain,
  updateChunkLoading,
  type ChunkTerrain,
} from '../engine/sim/chunks.js';
import { acquireSkill } from '../engine/sim/skillset.js';
import { rewardHeroEnemyKill } from '../engine/sim/hero-progression.js';
import { resetHeroEncounterState } from '../engine/sim/hero-passives.js';
import { createHeroUnlockTracker, type HeroUnlockTracker } from './hero-unlocks.js';
import {
  SUBCLASS_UNLOCK_ACTOR_DEFS,
  validateSubclassUnlockContent,
} from './content/subclass-unlocks.js';
import {
  SUBCLASS_ENEMY_ABILITIES,
  SUBCLASS_ENEMY_HAZARD_ABILITIES,
  SUBCLASS_ENEMY_PROJECTILES,
  SUBCLASS_ENEMY_STATUSES,
  SUBCLASS_ENEMY_SUMMON_ACTOR_DEFS,
} from './content/subclass-enemy-content.js';
import type { CombatResult } from '../engine/core/results.js';
import {
  autoCastArcBolt,
  autoCastHeroBasic,
  autoCastSlash,
  heroBasicAbilityId,
  syncSlashAutoCastCooldown,
} from './auto-cast.js';
import { MAP_HERO_ABILITIES } from './content/hero-abilities.js';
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
import { tickMapDeformation } from './map-manual-deformation.js';
import { tickStressRoom } from './stress-runtime.js';
import { MAP_LOAD_RADIUS } from './chunk-loading.js';
import type { StressRoomState } from './content/stress.js';
import type { RunState } from './run-state.js';
import {
  ensureMapSessionDeathLog,
  recordMapSessionDeath,
  type DeathCombatObservation,
} from './death-log.js';
import { clearCombatFeedback, recordCombatFeedback } from './combat-feedback.js';
import { createBossArena, createEliteArena, stepField, type FieldSession } from './field.js';
import {
  BOSS_ARENA_SPAWN,
  FIELD_BOSS_CONTROLLER_SETTINGS,
  FIELD_ELITE_CONTROLLER_SETTINGS,
  FIELD_PATTERNS,
  FIELD_PLAYER_RANGED_RANGE,
  FIELD_PROJECTILES,
} from './content/field.js';
import { WORLD_SKELETONS } from './content/skeletons.js';
import { SKILL_CATALOG, SKILL_PROGRESSIONS, SKILL_SYNERGIES } from './content/skills.js';
import {
  MAP_ACTOR_DEFS,
  MAP_ABILITIES,
  MAP_CONTENT,
  MAP_COMBAT_STATUSES,
  MAP_PLAYER,
  MAP_PLAYER_ATTACK_RANGE,
  type MapContent,
  type MapGameplayZoneDef,
  type MapArea,
} from './content/map.js';

export type CanonicalMapActor = Actor & MapActorState;
export { MAP_LOAD_RADIUS } from './chunk-loading.js';
export type MapArenaId = 'boss' | 'elite';
export type MapPosition = { x: number; y: number; z?: number };

export interface MapZoneRuntime {
  /** Current membership, used to produce a true entry edge. */
  active: boolean;
  /** Next status/damage application; never a negative acquisition latch. */
  timerMs: number;
}

export interface MapMainState {
  world: World;
  map: MapRuntime;
  /** Optional spatial ownership for chunk-based terrain; heights stay in map. */
  chunkTerrain?: ChunkTerrain;
  sim: Simulation;
  defs: DefinitionSet;
  pipe: CombatPipeline;
  targets: Actor[];
  aiControllers: Map<string, BossController>;
  zoneRuntime: MapZoneRuntime[];
  attackCooldownMs: number;
  playerPos: MapPosition;
  flags: { playerDead: boolean; won: boolean };
}

export interface MapSession {
  /** Active world/view state. It is the arena world while an arena is active. */
  world: World;
  sim: Simulation;
  defs: DefinitionSet;
  pipe: CombatPipeline;
  player: Actor;
  /** Persistent meta-progress shared by room and arena pipelines. */
  heroUnlocks: HeroUnlockTracker;
  targets: Actor[];
  aiControllers: Map<string, BossController>;
  /** The canonical main-map state remains available while an arena is active. */
  map: MapRuntime;
  chunkTerrain?: ChunkTerrain;
  /** Camera-driven neighbourhood; optional for legacy handcrafted sessions. */
  chunkLoadRadius?: number;
  content: MapContent;
  zoneRuntime: MapZoneRuntime[];
  attackCooldownMs: number;
  flags: { playerDead: boolean; won: boolean; bossDead?: boolean };
  main: MapMainState;
  arenas: Map<MapArenaId, FieldSession>;
  activeArenaId?: MapArenaId;
  /** Present only on the isolated debug stress session; never part of normal gameplay. */
  stress?: StressRoomState;
  /** Present on seeded room-run sessions; ordinary test-range sessions leave it undefined. */
  run?: RunState;
}

function clonePosition(pos: MapPosition): MapPosition {
  return { x: pos.x, y: pos.y, ...(pos.z !== undefined ? { z: pos.z } : {}) };
}

function mapActorInit(actor: Actor) {
  const existingZ = (actor.pos as MapPosition).z;
  return {
    id: actor.id,
    kind: actor.kind,
    team: actor.team,
    pos: actor.pos,
    ...(existingZ !== undefined ? { z: existingZ } : {}),
    radius: actor.radius,
    height: Math.max(1, actor.radius * 2),
    alive: actor.alive,
    buffed: (actor as Actor & { buffed?: boolean }).buffed === true,
  };
}

/** Create one canonical actor and register that exact object with the map core. */
export function addCanonicalMapActor(world: World, map: MapRuntime, actor: Actor): CanonicalMapActor {
  if (world.actors.has(actor.id)) throw new Error(`addCanonicalMapActor: duplicate actor '${actor.id}'`);
  addMapActor(map, mapActorInit(actor), actor as unknown as MapActorState);
  addActor(world, actor);
  return actor as CanonicalMapActor;
}

/** Restore a complete canonical actor without copying or replacing its state. */
export function restoreCanonicalMapActor(world: World, map: MapRuntime, actor: Actor): CanonicalMapActor {
  if (world.actors.has(actor.id)) throw new Error(`restoreCanonicalMapActor: duplicate actor '${actor.id}'`);
  if (!isMapActorState(actor)) throw new Error(`restoreCanonicalMapActor: actor '${actor.id}' has no vertical state`);
  restoreMapActorState(map, actor as unknown as MapActorState);
  addActor(world, actor);
  return actor as CanonicalMapActor;
}

/** Initialize actors materialized by boss AI or summons before the next map tick. */
export function ensureCanonicalMapActors(world: World, map: MapRuntime): void {
  // Encounter-owned adds can be reaped with their boss. Keep the canonical map
  // broadphase/view registry in sync with that lifecycle as well as new spawns.
  for (const id of [...map.actors.keys()]) {
    if (!world.actors.has(id)) map.actors.delete(id);
  }
  for (const actor of world.actors.values()) {
    const registered = map.actors.get(actor.id);
    if (registered) {
      if ((registered as unknown) !== (actor as unknown)) throw new Error(`ensureCanonicalMapActors: duplicate actor '${actor.id}'`);
      continue;
    }
    addMapActor(map, mapActorInit(actor), actor as unknown as MapActorState);
  }
}

/** Restore canonical bodies already present in a deserialized combat world. */
export function restoreCanonicalMapActors(world: World, map: MapRuntime): void {
  for (const actor of world.actors.values()) {
    if (!isMapActorState(actor)) throw new Error(`restoreCanonicalMapActors: actor '${actor.id}' has no vertical state`);
    restoreMapActorState(map, actor as unknown as MapActorState);
  }
}

/** Reinitialize a player body at the saved main-map position after an arena visit. */
export function respawnCanonicalMapActor(world: World, map: MapRuntime, actor: Actor): CanonicalMapActor {
  map.actors.delete(actor.id);
  addMapActor(map, mapActorInit(actor), actor as unknown as MapActorState);
  addActor(world, actor);
  return actor as CanonicalMapActor;
}

function createMapDefinitions(): DefinitionSet {
  const defs = createDefinitionSet();
  for (const status of [...MAP_COMBAT_STATUSES, ...SUBCLASS_ENEMY_STATUSES, ...HERO_ELEMENT_STATUSES, ...HERO_WARRIOR_STATUSES, ...HERO_LIGHT_STATUSES, ...HERO_BASE_CLASS_STATUSES]) {
    defs.statuses.register(status);
  }
  for (const ability of [...MAP_ABILITIES, ...HERO_BASIC_ABILITIES, ...SUBCLASS_ENEMY_ABILITIES, ...SUBCLASS_ENEMY_HAZARD_ABILITIES]) {
    defs.abilities.register(ability);
  }
  for (const ability of [...HERO_ELEMENT_ABILITIES, ...HERO_WARRIOR_ABILITIES, ...HERO_LIGHT_ABILITIES, ...HERO_BASE_CLASS_ABILITIES]) defs.heroCombatAbilities.register(ability);
  for (const projectile of [...FIELD_PROJECTILES, ...HERO_BASIC_PROJECTILES, ...HERO_ELEMENT_PROJECTILES, ...HERO_WARRIOR_PROJECTILES, ...HERO_LIGHT_PROJECTILES, ...SUBCLASS_ENEMY_PROJECTILES]) {
    defs.projectiles.register(projectile);
  }
  for (const skill of SKILL_PROGRESSIONS) defs.skills.register(skill);
  for (const synergy of SKILL_SYNERGIES) defs.synergies.register(synergy);
  for (const entry of SKILL_CATALOG) defs.abilityCatalog.register(entry);
  defs.heroKits = HERO_KITS;
  defs.baseHeroKits = HERO_BASE_KITS;
  defs.heroAbilities = [...MAP_HERO_ABILITIES, ...HERO_ALL_ABILITY_DEFINITIONS, ...HERO_BASE_CLASS_ABILITY_BINDINGS];
  for (const skeleton of WORLD_SKELETONS) defs.skeletons.register(skeleton);
  for (const actor of MAP_ACTOR_DEFS) defs.actors.register(actor);
  for (const actor of HERO_ACTOR_DEFS) defs.actors.register(actor);
  for (const actor of SUBCLASS_UNLOCK_ACTOR_DEFS) defs.actors.register(actor);
  for (const actor of SUBCLASS_ENEMY_SUMMON_ACTOR_DEFS) defs.actors.register(actor);
  for (const pattern of FIELD_PATTERNS) defs.bossPatterns.register(pattern);
  const unlockErrors = validateSubclassUnlockContent();
  if (unlockErrors.length > 0) throw new Error(`subclass unlock content invalid: ${unlockErrors.join('; ')}`);
  const errors = defs.validateReferences();
  if (errors.length > 0) throw new Error(`map definitions invalid: ${errors.join('; ')}`);
  return defs;
}

function validateMapZones(content: MapContent, defs: DefinitionSet): void {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const zone of content.zones) {
    if (ids.has(zone.id)) errors.push(`duplicate zone '${zone.id}'`);
    ids.add(zone.id);
    if (zone.kind === 'status') {
      if (!zone.statusId || !defs.statuses.has(zone.statusId)) errors.push(`zone '${zone.id}' has an unknown status`);
      for (const statusId of zone.removesStatusIds ?? []) {
        if (!defs.statuses.has(statusId)) errors.push(`zone '${zone.id}' removes unknown status '${statusId}'`);
      }
    }
    if (zone.kind === 'damage' && !zone.damage) errors.push(`damage zone '${zone.id}' has no damage`);
    if (zone.kind === 'skill' && (!zone.skillId || !defs.skills.has(zone.skillId))) {
      errors.push(`skill zone '${zone.id}' has an unknown skill`);
    }
  }
  if (errors.length > 0) throw new Error(`map zones invalid: ${errors.join('; ')}`);
}

function initialZoneRuntime(content: MapContent): MapZoneRuntime[] {
  return content.zones.map(() => ({ active: false, timerMs: 0 }));
}

export type MapPipelineObserver = (observation: DeathCombatObservation) => void;

interface PipelineInstrumentation {
  heroUnlocks?: HeroUnlockTracker;
  observers: Set<MapPipelineObserver>;
}

const instrumentedPipelines = new WeakMap<CombatPipeline, PipelineInstrumentation>();

function resultSourceId(result: CombatResult): string | undefined {
  if (result.kind === 'damage') return result.attribution.sourceId;
  if (result.kind === 'execute') return result.sourceId;
  return undefined;
}

/**
 * Observe the existing resolveEvent path without changing preview/apply purity.
 * Only a lethal player-side damage/execute result grants XP and advances a subclass
 * kill counter; expired summons and environmental/enemy-on-enemy deaths do not.
 */
export function instrumentMapPipeline(
  pipe: CombatPipeline,
  heroUnlocks?: HeroUnlockTracker,
  observer?: MapPipelineObserver,
): CombatPipeline {
  const existing = instrumentedPipelines.get(pipe);
  if (existing) {
    if (heroUnlocks) existing.heroUnlocks = heroUnlocks;
    if (observer) existing.observers.add(observer);
    return pipe;
  }
  const state: PipelineInstrumentation = { heroUnlocks, observers: new Set(observer ? [observer] : []) };
  instrumentedPipelines.set(pipe, state);
  const resolve = pipe.resolveEvent;
  pipe.resolveEvent = (world, event) => {
    const targetId = 'targetId' in event ? event.targetId : undefined;
    const target = targetId ? world.actors.get(targetId) : undefined;
    const wasAlive = target !== undefined && isAlive(target);
    const player = world.actors.get('player');
    const eventSourceId = 'sourceId' in event ? event.sourceId : undefined;
    const eventSource = eventSourceId ? world.actors.get(eventSourceId) : undefined;
    const result = resolve(world, event);
    const sourceId = resultSourceId(result) ?? eventSourceId;
    const playerSide = sourceId === player?.id || eventSource?.team === 'player';
    if (target && wasAlive && !isAlive(target) && player && isAlive(player) && playerSide && pipe.definitions) {
      rewardHeroEnemyKill(player, pipe.definitions, target);
      state.heroUnlocks?.recordKill(target.defId);
    }
    for (const observe of state.observers) {
      observe({ world, event, result, target, source: eventSource, wasAlive });
    }
    return result;
  };
  return pipe;
}

const sessionObservers = new WeakMap<MapSession, MapPipelineObserver>();

/**
 * Attach death attribution to every pipeline owned by a run session. The observer is
 * stable per session, so repeated room/arena ticks do not wrap a pipeline twice.
 */
export function ensureMapSessionObservation(session: MapSession): void {
  let observer = sessionObservers.get(session);
  if (!observer) {
    observer = (observation) => {
      recordCombatFeedback(session, observation);
      recordMapSessionDeath(session, observation);
    };
    sessionObservers.set(session, observer);
  }
  instrumentBossStagger(session.pipe, (world) => {
    const arena = activeMapArena(session);
    if (arena && session.pipe === arena.pipe) return [arena.ctl];
    return [...session.aiControllers.values()].filter((controller) => world.actors.has(controller.bossId));
  });
  instrumentMapPipeline(session.pipe, session.heroUnlocks, observer);
  const arena = activeMapArena(session);
  if (arena) {
    instrumentBossStagger(arena.pipe, () => [arena.ctl]);
    instrumentMapPipeline(arena.pipe, session.heroUnlocks, observer);
  }
  ensureMapSessionDeathLog(session);
}

export interface CreateMapSessionOptions {
  /** Share one persistent profile tracker across room transitions and arenas. */
  heroUnlocks?: HeroUnlockTracker;
}

export function createMapSession(
  content: MapContent = MAP_CONTENT,
  seed = 20261230,
  options: CreateMapSessionOptions = {},
): MapSession {
  const heroUnlocks = options.heroUnlocks ?? createHeroUnlockTracker();
  const defs = createMapDefinitions();
  for (const def of content.actorDefs ?? []) defs.actors.register(def);
  const contentReferenceErrors = defs.validateReferences();
  if (contentReferenceErrors.length > 0) throw new Error(`content definitions invalid: ${contentReferenceErrors.join('; ')}`);
  validateMapZones(content, defs);
  const map = createMap(content.definition);
  const chunkTerrain = content.definition.chunkSize !== undefined && content.definition.cellsPerChunk !== undefined
    ? createChunkTerrain(map, content.definition.chunkSize, content.definition.cellsPerChunk)
    : undefined;
  if (chunkTerrain) updateChunkLoading(chunkTerrain.manager, content.spawn, MAP_LOAD_RADIUS);
  const world = createWorld({
    seed,
    bounds: content.definition.bounds,
    obstacles: content.obstacles,
  });
  ensureSummonRegistry(world);
  const pipe = instrumentMapPipeline(createCombatPipeline({ definitions: defs }), heroUnlocks);
  installBaseKitPipelineHooks(pipe);
  const playerDef = defs.actors.tryGet(MAP_PLAYER.id);
  if (!playerDef) throw new Error(`map player definition '${MAP_PLAYER.id}' is missing`);
  const player = addCanonicalMapActor(world, map, createActor({ id: 'player', def: playerDef, pos: content.spawn }));
  const sim = createSimulation(world, pipe);
  const zoneRuntime = initialZoneRuntime(content);
  const targets: Actor[] = [];
  const aiControllers = new Map<string, BossController>();
  const main: MapMainState = {
    world,
    map,
    chunkTerrain,
    sim,
    defs,
    pipe,
    targets,
    aiControllers,
    zoneRuntime,
    attackCooldownMs: 0,
    playerPos: clonePosition(player.pos),
    flags: { playerDead: false, won: false },
  };
  return {
    ...main,
    player,
    heroUnlocks,
    chunkLoadRadius: MAP_LOAD_RADIUS,
    content,
    flags: { playerDead: false, won: false },
    main,
    arenas: new Map(),
  };
}

export function activeMapArena(session: MapSession): FieldSession | undefined {
  return session.activeArenaId ? session.arenas.get(session.activeArenaId) : undefined;
}

/** Content-owned controller profile for boss/elite actors in any map session. */
export function mapAiControllerSettings(
  actor: Actor,
  def?: ActorDef,
): Partial<Pick<CreateBossControllerOptions,
  'phaseTriggers' | 'phaseTransitionMs' | 'recoveryScaleByPhase' | 'parallelThreats'>> {
  // Subclass bosses are hybrid ability/pattern fights, not the canonical
  // three-phase warden. Keep their authored phase fixed while their random
  // pattern subset and ability kit alternate situationally.
  if (def?.enemyKit) {
    return { phaseTriggers: [], phaseTransitionMs: 0, recoveryScaleByPhase: {}, parallelThreats: true };
  }
  if (actor.kind === 'boss') return FIELD_BOSS_CONTROLLER_SETTINGS;
  if (actor.kind === 'elite') return FIELD_ELITE_CONTROLLER_SETTINGS;
  return {};
}

export function ensureMapAiController(session: MapSession, actor: Actor): BossController | undefined {
  if (session.activeArenaId) return undefined;
  const def = session.defs.actors.tryGet(actor.defId);
  if (!def?.ai || (actor.kind !== 'enemy' && actor.kind !== 'boss' && actor.kind !== 'elite')) return undefined;
  if (def.ai.profile === 'abilities' && def.ai.patternPool !== 'boss') {
    // Ability-only AI owns cooldown/cast state on the actor, not a BossController.
    session.aiControllers.delete(actor.id);
    delete actor.components.ai;
    return undefined;
  }
  const existing = session.aiControllers.get(actor.id);
  if (existing) return existing;
  const controller = createBossController(session.world, {
    ...mapAiControllerSettings(actor, def),
    bossId: actor.id,
    defs: session.defs,
    actor,
    aiProfile: def.ai.profile === 'abilities' ? 'full' : def.ai.profile ?? 'basic',
    patternIds: def.ai.patternIds,
    patternPool: def.ai.patternPool,
    patternCount: def.ai.patternCount,
  });
  session.aiControllers.set(actor.id, controller);
  actor.components.ai = { controllerId: actor.id };
  return controller;
}

export function registerMapTarget(session: MapSession, actor: Actor): void {
  if (!session.targets.includes(actor)) session.targets.push(actor);
  ensureMapAiController(session, actor);
}

/** Whether the active room still has a living enemy, including summoned enemies. */
export function hasLivingMapEnemies(session: MapSession): boolean {
  for (const actor of session.world.actors.values()) {
    if (actor.team === 'enemy' && isAlive(actor)) return true;
  }
  return false;
}

function pointInArea(pos: { x: number; y: number }, area: MapArea): boolean {
  if (area.shape === 'circle') return Math.hypot(pos.x - area.x, pos.y - area.y) <= area.radius;
  return Math.abs(pos.x - area.x) <= area.w / 2 && Math.abs(pos.y - area.y) <= area.h / 2;
}

function tickMapZones(session: MapSession, dtMs: number): void {
  if (session.activeArenaId) return;
  const player = session.player;
  const zones = session.content.zones;
  const states = session.zoneRuntime;
  const active = zones.map((zone) => pointInArea(player.pos, zone.area));
  const entered = zones.map((zone, index) => active[index] && !states[index].active);
  for (let i = 0; i < zones.length; i += 1) {
    states[i].active = active[i];
    if (!active[i]) states[i].timerMs = 0;
  }
  const safe = zones.some((zone, index) => zone.kind === 'safe' && active[index]);

  for (let i = 0; i < zones.length; i += 1) {
    const zone = zones[i];
    const state = states[i];
    if (!active[i]) continue;
    if (zone.kind === 'safe') continue;
    if (zone.kind === 'skill') {
      // Acquisition is entry-driven. Restoring an already-active pad does not grant
      // it again, and there is deliberately no negative zoneTimers latch.
      if (entered[i] && zone.skillId) acquireSkill(player, session.defs, zone.skillId);
      continue;
    }
    state.timerMs = Math.max(0, state.timerMs - dtMs);
    const due = entered[i] || state.timerMs <= 0;
    if (!due) continue;
    if (zone.kind === 'status' && zone.statusId) {
      for (const statusId of zone.removesStatusIds ?? []) {
        session.pipe.resolveEvent(session.world, statusRemoveEvent({
          sourceId: zone.id, targetId: player.id, statusId,
        }));
      }
      session.pipe.resolveEvent(session.world, statusApplyEvent({
        sourceId: zone.id, targetId: player.id, statusId: zone.statusId, abilityId: zone.id,
      }));
    } else if (zone.kind === 'damage' && zone.damage && !safe) {
      session.pipe.resolveEvent(session.world, damageEvent({
        sourceId: zone.id,
        targetId: player.id,
        amount: zone.damage.amount,
        damageType: zone.damage.damageType,
        ...(zone.damage.element ? { element: zone.damage.element } : {}),
        abilityId: zone.id,
      }));
    }
    state.timerMs = zone.applyEveryMs ?? (zone.kind === 'damage' ? 600 : 700);
  }
}

function mapEnemyCanMove(session: MapSession, actor: Actor): boolean {
  const controller = session.aiControllers.get(actor.id);
  if (!controller) return true;
  return activeAttacks(controller).every((attack) => attack.stage === 'recovery');
}

function tickMapAiControllers(session: MapSession): Set<string> {
  const busyAbilityActors = new Set<string>();
  for (const controller of session.aiControllers.values()) {
    if (!session.world.actors.has(controller.bossId)) continue;
    tickBoss(session.world, controller, FIXED_STEP_MS, session.pipe);
    if (activeAttacks(controller).some((attack) => attack.stage !== 'recovery')) {
      busyAbilityActors.add(controller.bossId);
    }
  }
  return busyAbilityActors;
}

/** Canonical opposing scene targets plus live opposing summons, deduplicated by id. */
function mapSceneTargets(session: MapSession): Actor[] {
  const pool = new Map<string, Actor>();
  const opposing = (candidate: Actor) => candidate.team !== 'neutral' && candidate.team !== session.player.team;
  for (const candidate of session.targets) {
    if (opposing(candidate) && session.world.actors.get(candidate.id) === candidate) pool.set(candidate.id, candidate);
  }
  for (const instance of session.world.summons?.byId.values() ?? []) {
    const candidate = session.world.actors.get(instance.id);
    if (candidate && opposing(candidate)) pool.set(candidate.id, candidate);
  }
  return [...pool.values()];
}

function autoAttack(session: MapSession): boolean {
  const autoCast = {
    world: session.world,
    defs: session.defs,
    pipe: session.pipe,
    player: session.player,
    attackCooldownMs: session.attackCooldownMs,
  };
  const closer = (candidate: Actor, best: Actor | null, distance: number, bestDistance: number): boolean =>
    distance < bestDistance - 1e-9 || (best !== null && Math.abs(distance - bestDistance) <= 1e-9 && candidate.id < best.id);

  const pool = mapSceneTargets(session);
  const targetIds = pool.map((candidate) => candidate.id);
  const heroAbilityId = heroBasicAbilityId(session.player);
  if (heroAbilityId) {
    const definition = resolveHeroAbilityDef(session.defs, session.player, heroAbilityId);
    if (!definition) return false;
    // Use the ability's own range, team, target-pool and line-of-sight rules for
    // selection as well as execution. A blocked nearer target must not prevent
    // the basic attack from choosing another valid target.
    const selected = automaticAbilityTarget(
      session.world, session.player, definition, undefined, targetIds,
    );
    const target = selected?.target;
    if (!target) return false;
    const accepted = autoCastHeroBasic(autoCast, target.id, targetIds);
    session.attackCooldownMs = autoCast.attackCooldownMs;
    return accepted;
  }

  session.attackCooldownMs = syncSlashAutoCastCooldown(autoCast);
  let melee: Actor | null = null;
  let ranged: Actor | null = null;
  let meleeDistance = Infinity;
  let rangedDistance = Infinity;
  for (const target of pool) {
    if (!isAlive(target)) continue;
    const distance = dist(session.player.pos, target.pos);
    if (distance <= MAP_PLAYER_ATTACK_RANGE + session.player.radius + target.radius && closer(target, melee, distance, meleeDistance)) {
      melee = target;
      meleeDistance = distance;
    }
    if (session.content.rangedAutoAttack && distance <= FIELD_PLAYER_RANGED_RANGE + target.radius && closer(target, ranged, distance, rangedDistance)) {
      ranged = target;
      rangedDistance = distance;
    }
  }
  if (melee) {
    if (session.attackCooldownMs > 0) return false;
    const accepted = autoCastSlash(autoCast, melee.id, targetIds);
    session.attackCooldownMs = autoCast.attackCooldownMs;
    return accepted;
  }
  return session.content.rangedAutoAttack && ranged !== null
    ? autoCastArcBolt(autoCast, ranged.id, targetIds)
    : false;
}

/** Resolve map intents through the existing combat pipeline, not a second damage path. */
function resolveMapEvents(session: MapSession, events: readonly MapEvent[]): void {
  for (const event of events) {
    if (event.kind === 'actorLiquid' && event.effect === 'damage_respawn' && event.damage) {
      session.pipe.resolveEvent(session.world, damageEvent({
        sourceId: event.segmentId,
        targetId: event.actorId,
        damageType: event.damage.damageType,
        amount: event.damage.amount,
        abilityId: `map:${event.segmentId}`,
      }));
    }
    if (event.kind === 'actorDied') {
      const actor = session.world.actors.get(event.actorId);
      if (actor) {
        actor.hp = 0;
        actor.alive = false;
        cancelDodge(actor);
      }
    }
    if (event.kind === 'dodgeEnded' || event.kind === 'actorRespawned') {
      const actor = session.world.actors.get(event.actorId);
      const component = actor?.components.dodge;
      if (component) {
        delete component.activeUntilMs;
        delete component.direction;
        delete component.speed;
      }
      if (actor) actor.vel = { x: 0, y: 0 };
    }
  }
  if (events.length > 0) invalidateActorGrid(session.world);
}

/** Advance one fixed step in either the canonical map or a retained arena. */
export function stepMapSession(session: MapSession, commands: readonly InputCommand[]): void {
  ensureMapSessionObservation(session);
  const arena = activeMapArena(session);
  if (arena) {
    instrumentMapPipeline(arena.pipe, session.heroUnlocks);
    arena.player = session.player;
    arena.attackCooldownMs = session.attackCooldownMs;
    stepField(arena, commands);
    session.attackCooldownMs = arena.attackCooldownMs;
    session.flags.playerDead = arena.flags.playerDead;
    session.flags.won = arena.flags.won;
    session.flags.bossDead = arena.flags.bossDead;
    return;
  }

  if (session.main.chunkTerrain) {
    updateChunkLoading(
      session.main.chunkTerrain.manager,
      session.player.pos,
      session.chunkLoadRadius ?? MAP_LOAD_RADIUS,
    );
  }
  ensureCanonicalMapActors(session.main.world, session.main.map);
  session.sim.heroTargetPool = mapSceneTargets(session).map((candidate) => candidate.id);
  enqueueCommands(session.sim, commands);
  const mapEvents = stepMapFixed(session.sim, session.main.map, FIXED_STEP_MS);
  resolveMapEvents(session, mapEvents);
  tickMapDeformation(session.world);
  ensureCanonicalMapActors(session.main.world, session.main.map);
  tickEnemyMovement(session.world, FIXED_STEP_MS, {
    canMove: (actor) => mapEnemyCanMove(session, actor),
    map: session.main.map,
  });
  const busyAbilityActors = tickMapAiControllers(session);
  tickEnemyAbilityAI(session.world, session.defs, session.pipe, { skipActorIds: busyAbilityActors });
  const encounterSpawns = tickEnemyEncounterAI(session.world, session.defs, session.pipe);
  for (const actor of encounterSpawns) registerMapTarget(session, actor);
  pruneRemovedTargets(session.targets, session.world);
  if (session.main.targets !== session.targets) pruneRemovedTargets(session.main.targets, session.world);
  ensureCanonicalMapActors(session.main.world, session.main.map);
  tickPulls(session.world, FIXED_STEP_MS, session.main.map);
  tickKnockbacks(session.world, FIXED_STEP_MS, session.main.map);
  if (session.attackCooldownMs > 0) session.attackCooldownMs = Math.max(0, session.attackCooldownMs - FIXED_STEP_MS);
  tickSummons(session.world, session.defs, session.pipe, FIXED_STEP_MS, session.main.map);
  ensureCanonicalMapActors(session.main.world, session.main.map);
  tickMapZones(session, FIXED_STEP_MS);
  autoAttack(session);
  session.flags.playerDead = !isAlive(session.player);
  session.flags.won = false;
  session.main.flags = { ...session.flags };
  session.main.attackCooldownMs = session.attackCooldownMs;
  invalidateActorGrid(session.world);
  tickStressRoom(session);
}

function clearPlayerIntents(sim: Simulation, playerId: string): void {
  sim.pendingMoves.delete(playerId);
  sim.pendingActions = sim.pendingActions.filter((entry) => entry.actorId !== playerId);
  sim.pendingDodges = sim.pendingDodges.filter((entry) => entry.actorId !== playerId);
}

function activateArena(session: MapSession, id: MapArenaId, field: FieldSession): void {
  clearCombatFeedback(session);
  const player = session.player;
  instrumentMapPipeline(field.pipe, session.heroUnlocks);
  session.main.playerPos = clonePosition(player.pos);
  session.main.attackCooldownMs = session.attackCooldownMs;
  removeActor(session.main.world, player.id);
  session.main.map.actors.delete(player.id);
  cancelDodge(player);
  resetHeroEncounterState(player);
  clearPulls(session.main.world);
  clearKnockbacks(session.main.world);
  clearProjectiles(session.main.world);
  clearPlayerIntents(session.main.sim, player.id);

  const placeholder = field.world.actors.get(field.player.id);
  if (placeholder && placeholder !== player) removeActor(field.world, placeholder.id);
  field.player = player;
  if (!field.world.actors.has(player.id)) addActor(field.world, player);
  field.attackCooldownMs = session.main.attackCooldownMs;
  field.flags.playerDead = !isAlive(player);
  field.flags.bossDead = !isAlive(field.boss);
  field.flags.won = field.flags.bossDead && !field.flags.playerDead;
  clearPlayerIntents(field.sim, player.id);
  player.pos = { ...player.pos, ...BOSS_ARENA_SPAWN };
  invalidateActorGrid(field.world);

  session.activeArenaId = id;
  session.world = field.world;
  session.sim = field.sim;
  session.defs = field.defs;
  session.pipe = field.pipe;
  session.targets = field.targets;
  session.aiControllers = new Map();
  session.zoneRuntime = [];
  session.attackCooldownMs = field.attackCooldownMs;
  session.flags = {
    playerDead: field.flags.playerDead,
    won: field.flags.won,
    bossDead: field.flags.bossDead,
  };
  ensureMapSessionObservation(session);
}

/** Enter a retained boss/elite arena directly; no old scene transition is involved. */
export function enterMapArena(session: MapSession, id: MapArenaId): void {
  if (session.activeArenaId === id) return;
  if (session.activeArenaId) leaveMapArena(session);
  let field = session.arenas.get(id);
  if (!field) {
    field = id === 'boss' ? createBossArena(session.player) : createEliteArena(session.player);
    session.arenas.set(id, field);
  }
  activateArena(session, id, field);
}

/** Return to the exact canonical test-range world and player position. */
export function leaveMapArena(session: MapSession): void {
  const id = session.activeArenaId;
  if (!id) return;
  clearCombatFeedback(session);
  const field = session.arenas.get(id);
  if (!field) throw new Error(`leaveMapArena: missing '${id}' arena`);
  session.main.attackCooldownMs = field.attackCooldownMs;
  removeActor(field.world, session.player.id);
  resetHeroEncounterState(session.player);
  clearPlayerIntents(field.sim, session.player.id);
  session.player.pos = clonePosition(session.main.playerPos);
  respawnCanonicalMapActor(session.main.world, session.main.map, session.player);
  invalidateActorGrid(session.main.world);

  session.activeArenaId = undefined;
  session.world = session.main.world;
  session.sim = session.main.sim;
  session.defs = session.main.defs;
  session.pipe = session.main.pipe;
  session.targets = session.main.targets;
  session.aiControllers = session.main.aiControllers;
  session.zoneRuntime = session.main.zoneRuntime;
  session.attackCooldownMs = session.main.attackCooldownMs;
  session.flags = { ...session.main.flags, playerDead: !isAlive(session.player) };
  session.main.flags = { ...session.flags };
  ensureMapSessionObservation(session);
}

/** The controller exposed by debug UI in either the map or a retained arena. */
export function activeMapPatternController(session: MapSession): BossController | undefined {
  const arena = activeMapArena(session);
  if (arena) return arena.ctl;
  const controllers = [...session.aiControllers.values()]
    .filter((controller) => session.world.actors.has(controller.bossId));
  return controllers.find((controller) => activeAttacks(controller).length > 0) ?? controllers.at(-1);
}

/** Update the camera-driven chunk neighbourhood without touching canonical terrain. */
export function setMapSessionChunkLoadRadius(session: MapSession, radius: number): void {
  if (!Number.isFinite(radius) || radius < 0) throw new Error('chunk load radius must be a finite non-negative number');
  const next = Math.floor(radius);
  session.chunkLoadRadius = next;
  const terrain = session.main.chunkTerrain;
  if (!terrain) return;
  const pos = session.activeArenaId ? session.main.playerPos : session.player.pos;
  updateChunkLoading(terrain.manager, pos, next);
}

/** Debug teleport within the current world; arena targets use enterMapArena. */
export function teleportMapSession(session: MapSession, pos: { x: number; y: number }): void {
  session.player.pos = { ...session.player.pos, ...pos };
  session.player.vel = { x: 0, y: 0 };
  if (!session.activeArenaId) {
    session.main.playerPos = clonePosition(session.player.pos);
    if (session.main.chunkTerrain) {
      updateChunkLoading(
        session.main.chunkTerrain.manager,
        session.player.pos,
        session.chunkLoadRadius ?? MAP_LOAD_RADIUS,
      );
    }
  }
  invalidateActorGrid(session.world);
}
