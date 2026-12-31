// game/world.ts
// Browser-independent session for the multi-scene map. Each regular scene keeps its
// own World and actors; the player is transferred between them through portals.
// The legacy boss court is a scene backed by the original FieldSession, so its AI,
// phases, summons and leash rules remain intact. All combat uses the combat pipeline.

import { createDefinitionSet, type DefinitionSet } from '../engine/core/definitions.js';
import type { CombatPipeline } from '../engine/core/combat-contracts.js';
import { collectDotTicks, commitStatusTimers, createCombatPipeline } from '../engine/core/combat.js';
import { dist } from '../engine/core/math.js';
import type { InputCommand } from '../engine/sim/input.js';
import { createActor, isAlive, type Actor } from '../engine/sim/actor.js';
import { addActor, createWorld, removeActor, type World } from '../engine/sim/world.js';
import {
  chunkAt,
  createChunkManager,
  updateChunkLoading,
  type ChunkManager,
} from '../engine/sim/chunks.js';
import type { SummonInstance } from '../engine/sim/summons.js';
import type { ProjectileInstance } from '../engine/core/projectile.js';
import { clearProjectiles } from '../engine/sim/projectiles.js';
import type { KnockbackState, PullState } from '../engine/sim/pulls.js';
import { createSimulation, enqueueCommands, stepFixed, FIXED_STEP_MS, type Simulation } from '../engine/sim/simulation.js';
import { invalidateActorGrid } from '../engine/sim/collision.js';
import { tickPulls, tickKnockbacks, clearPulls, clearKnockbacks } from '../engine/sim/pulls.js';
import { ensureSummonRegistry, expireSummons, tickSummons } from '../engine/sim/summons.js';
import { tickEnemyMovement } from '../engine/sim/enemy-movement.js';
import { acquireSkill } from '../engine/sim/skillset.js';
import {
  activeAttacks,
  createBossController,
  resetBossFight,
  tickBoss,
  type BossController,
} from '../engine/sim/boss.js';
import { tickManualDeformation } from './manual-deformation.js';
import { cancelDodge } from '../engine/sim/dodge.js';
import { tickSceneZoneEffects } from '../engine/sim/scene-effects.js';
import { autoCastArcBolt, autoCastSlash, syncSlashAutoCastCooldown } from './auto-cast.js';
import {
  createSceneRuntime,
  enterScene,
  tickScene,
  type SceneRuntime,
  type SceneTransition,
} from '../engine/sim/scene.js';
import { validateSceneCatalog, type SceneCatalog, type SceneDef } from '../engine/core/scene.js';
import { createBossArena, createEliteArena, stepField, type FieldSession } from './field.js';
import {
  BOSS_SCENE_ID,
  ELITE_SCENE_ID,
  MANUAL_SCENE_ID,
  WORLD_ACTOR_DEFS,
  WORLD_ABILITIES,
  WORLD_PLAYER,
  WORLD_PLAYER_ATTACK_RANGE,
  WORLD_SCENE_CATALOG,
  WORLD_STATUSES,
} from './content/scenes.js';
import { WORLD_SKELETONS } from './content/skeletons.js';
import { FIELD_PATTERNS, FIELD_PROJECTILES, FIELD_PLAYER_RANGED_RANGE } from './content/field.js';
import { SKILL_PROGRESSIONS, SKILL_SYNERGIES } from './content/skills.js';

export interface WorldSceneInstance {
  def: SceneDef;
  world: World;
  /** Enemy actors placed in this scene; their state survives scene transitions. */
  targets: Actor[];
  /** Live pattern-AI controllers owned by debug-summoned or explicitly placed actors. */
  aiControllers: Map<string, BossController>;
  /** Per-zone effect timers, index-aligned with def.zones. */
  zoneTimers: number[];
  /** Definitions and pipeline used by this scene (the boss arena has its own set). */
  defs: DefinitionSet;
  pipe: CombatPipeline;
  /** Optional field-backed boss or phase-less elite arena delegate. */
  field?: FieldSession;
  /** Stable iteration order for deterministic simulation across load/unload/restore. */
  actorOrder: string[];
  /** Spatial lifecycle grid for this scene. */
  chunks: ChunkManager;
  /** Actors and their registries are retained here while their chunks are unloaded. */
  suspendedActors: Map<string, Actor>;
  suspendedSummons: Map<string, SummonInstance>;
  suspendedPulls: PullState[];
  suspendedKnockbacks: KnockbackState[];
  /** Projectiles owned by suspended actors stay paused until their source reloads. */
  suspendedProjectiles: ProjectileInstance[];
}

export interface WorldSessionOptions {
  /** Enable spatial loading. The browser enables it by default; tests may disable it. */
  chunks?: boolean;
  /** Default chunk edge length in world units. */
  chunkSize?: number;
  /** Square neighbourhood radius around the player, in chunks. */
  chunkRadius?: number;
}

export interface WorldSession {
  defs: DefinitionSet;
  catalog: SceneCatalog;
  runtime: SceneRuntime;
  scenes: Map<string, WorldSceneInstance>;
  currentSceneId: string;
  /** Active scene's world and fixed-step simulation. */
  world: World;
  sim: Simulation;
  pipe: CombatPipeline;
  player: Actor;
  targets: Actor[];
  attackCooldownMs: number;
  lastTransition: string;
  flags: { playerDead: boolean; won: boolean };
  /** Whether spatial chunk loading is active for this session. */
  chunkLoading: boolean;
  chunkRadius: number;
}

export function currentWorldScene(s: WorldSession): WorldSceneInstance {
  const scene = s.scenes.get(s.currentSceneId);
  if (!scene) throw new Error(`currentWorldScene: missing '${s.currentSceneId}'`);
  return scene;
}

/**
 * Attach the scene-owned pattern controller for an actor whose definition opts into
 * AI. The actor may be chunk-suspended during restore; `actor` is then supplied
 * explicitly while the fresh definition set remains the source of content config.
 */
export function ensureSceneAiController(instance: WorldSceneInstance, actor: Actor): BossController | undefined {
  const def = instance.defs.actors.tryGet(actor.defId);
  if (!def?.ai || (actor.kind !== 'enemy' && actor.kind !== 'boss' && actor.kind !== 'elite')) return undefined;
  const existing = instance.aiControllers.get(actor.id);
  if (existing) return existing;
  const controller = createBossController(instance.world, {
    bossId: actor.id,
    defs: instance.defs,
    actor,
    aiProfile: def.ai.profile ?? 'basic',
    patternIds: def.ai.patternIds,
  });
  instance.aiControllers.set(actor.id, controller);
  actor.components.ai = { controllerId: actor.id };
  return controller;
}

/** Reconcile controllers after chunk loading, debug spawning, or snapshot restore. */
export function syncSceneAiControllers(instance: WorldSceneInstance): void {
  const actors = new Map(instance.suspendedActors);
  for (const actor of instance.world.actors.values()) actors.set(actor.id, actor);
  for (const id of [...instance.aiControllers.keys()]) {
    if (!actors.has(id)) instance.aiControllers.delete(id);
  }
  for (const actor of actors.values()) ensureSceneAiController(instance, actor);
}

/** A pattern cast roots its owner; recovery remains a deliberate repositioning window. */
export function sceneEnemyCanMove(instance: WorldSceneInstance, actor: Actor): boolean {
  const controller = instance.aiControllers.get(actor.id);
  if (!controller) return true;
  return activeAttacks(controller).every((attack) => attack.stage === 'recovery');
}

/** Tick only live actors; suspended/inactive scene AI remains paused with its actor. */
export function tickSceneAiControllers(instance: WorldSceneInstance): void {
  for (const controller of instance.aiControllers.values()) {
    if (!instance.world.actors.has(controller.bossId)) continue;
    tickBoss(instance.world, controller, FIXED_STEP_MS, instance.pipe);
  }
}

function makeSceneInstances(
  catalog: SceneCatalog,
  defs: DefinitionSet,
  pipe: CombatPipeline,
  options: WorldSessionOptions,
): Map<string, WorldSceneInstance> {
  const scenes = new Map<string, WorldSceneInstance>();
  catalog.scenes.forEach((def, sceneIndex) => {
    const world = createWorld({
      seed: 20261231 + sceneIndex * 7919,
      bounds: def.bounds,
      obstacles: def.obstacles,
    });
    ensureSummonRegistry(world);
    const targets: Actor[] = [];
    const actorOrder: string[] = [];
    (def.actors ?? []).forEach((placement, actorIndex) => {
      const actorDef = defs.actors.tryGet(placement.defId);
      if (!actorDef) throw new Error(`scene actor definition missing '${placement.defId}'`);
      const id = placement.id ?? `${def.id}_${placement.defId}_${actorIndex}`;
      const actor = createActor({ id, def: actorDef, pos: placement.pos });
      addActor(world, actor);
      actorOrder.push(actor.id);
      if (actor.team === 'enemy') targets.push(actor);
    });
    // The legacy boss controller is arena-scoped: one persistent chunk keeps its
    // attack, summons and leash state together. Regular scenes use smaller chunks.
    const width = def.bounds.maxX - def.bounds.minX;
    const height = def.bounds.maxY - def.bounds.minY;
    const chunkSize = def.id === BOSS_SCENE_ID || def.id === ELITE_SCENE_ID
      ? Math.max(width, height)
      : options.chunkSize ?? 12;
    const instance: WorldSceneInstance = {
      def,
      world,
      targets,
      aiControllers: new Map(),
      zoneTimers: (def.zones ?? []).map(() => 0),
      defs,
      pipe,
      actorOrder,
      chunks: createChunkManager(def.bounds, chunkSize),
      suspendedActors: new Map(),
      suspendedSummons: new Map(),
      suspendedPulls: [],
      suspendedKnockbacks: [],
      suspendedProjectiles: [],
    };
    scenes.set(def.id, instance);
    syncSceneAiControllers(instance);
  });
  return scenes;
}

/** Attach a field-backed arena session without duplicating its actors. */
function prepareFieldScene(instance: WorldSceneInstance, field: FieldSession): void {
  instance.field = field;
  field.rangedAutoAttack = instance.def.rangedAutoAttack === true;
  instance.world = field.world;
  instance.targets = field.targets;
  instance.actorOrder = [...field.world.actors.keys()];
  instance.zoneTimers = field.zoneTimers;
  instance.defs = field.defs;
  instance.pipe = field.pipe;
}

/** Transfer the shared player into a field scene, replacing its inactive placeholder. */
function activateFieldScene(instance: WorldSceneInstance, player: Actor): void {
  const field = instance.field;
  if (!field) return;
  const placeholder = field.world.actors.get(field.player.id);
  if (placeholder && placeholder !== player) removeActor(field.world, placeholder.id);
  field.player = player;
  if (!field.world.actors.has(player.id)) addActor(field.world, player);
  if (!field.sim || field.sim.world !== field.world) field.sim = createSimulation(field.world, field.pipe);
  // Do not carry an old scene's movement intent through a portal.
  field.sim.pendingMoves.delete(player.id);
  field.sim.pendingActions = field.sim.pendingActions.filter((action) => action.actorId !== player.id);
  field.sim.pendingDodges = field.sim.pendingDodges.filter((request) => request.actorId !== player.id);
  field.flags.playerDead = !isAlive(player);
  field.flags.bossDead = !isAlive(field.boss);
  field.flags.won = field.flags.bossDead && !field.flags.playerDead;
}

export function createWorldSession(
  catalog: SceneCatalog = WORLD_SCENE_CATALOG,
  options: WorldSessionOptions = {},
): WorldSession {
  if (options.chunkSize !== undefined && (!Number.isFinite(options.chunkSize) || options.chunkSize <= 0)) {
    throw new Error(`createWorldSession: chunkSize must be > 0, got ${options.chunkSize}`);
  }
  if (options.chunkRadius !== undefined && (!Number.isInteger(options.chunkRadius) || options.chunkRadius < 0)) {
    throw new Error(`createWorldSession: chunkRadius must be a non-negative integer, got ${options.chunkRadius}`);
  }
  const catalogErrors = validateSceneCatalog(catalog);
  if (catalogErrors.length) throw new Error(`world content invalid: ${catalogErrors.join('; ')}`);

  const defs = createDefinitionSet();
  for (const status of WORLD_STATUSES) defs.statuses.register(status);
  for (const ability of WORLD_ABILITIES) defs.abilities.register(ability);
  for (const projectile of FIELD_PROJECTILES) defs.projectiles.register(projectile);
  for (const skill of SKILL_PROGRESSIONS) defs.skills.register(skill);
  for (const synergy of SKILL_SYNERGIES) defs.synergies.register(synergy);
  for (const skeleton of WORLD_SKELETONS) defs.skeletons.register(skeleton);
  for (const actor of WORLD_ACTOR_DEFS) defs.actors.register(actor);
  for (const pattern of FIELD_PATTERNS) defs.bossPatterns.register(pattern);
  const referenceErrors = defs.validateReferences();
  for (const scene of catalog.scenes) {
    for (const placement of scene.actors ?? []) {
      if (!defs.actors.has(placement.defId)) referenceErrors.push(`scene '${scene.id}' actor '${placement.defId}' is not registered`);
    }
    for (const zone of scene.zones ?? []) {
      if (zone.kind === 'skill' && zone.skillId && !defs.skills.has(zone.skillId)) {
        referenceErrors.push(`scene '${scene.id}' zone '${zone.id}' skill '${zone.skillId}' is not registered`);
      }
      if (zone.kind === 'status' && zone.statusId && !defs.statuses.has(zone.statusId)) {
        referenceErrors.push(`scene '${scene.id}' zone '${zone.id}' status '${zone.statusId}' is not registered`);
      }
      for (const statusId of zone.removesStatusIds ?? []) {
        if (!defs.statuses.has(statusId)) {
          referenceErrors.push(`scene '${scene.id}' zone '${zone.id}' removes unregistered status '${statusId}'`);
        }
      }
    }
  }
  if (referenceErrors.length) throw new Error(`world references invalid: ${referenceErrors.join('; ')}`);

  const pipe = createCombatPipeline({ definitions: defs });
  const scenes = makeSceneInstances(catalog, defs, pipe, options);
  for (const scene of catalog.scenes) {
    const instance = scenes.get(scene.id)!;
    if (scene.id === BOSS_SCENE_ID) prepareFieldScene(instance, createBossArena());
    if (scene.id === ELITE_SCENE_ID) prepareFieldScene(instance, createEliteArena());
  }

  const initial = scenes.get(catalog.initialSceneId);
  if (!initial) throw new Error(`createWorldSession: missing initial scene '${catalog.initialSceneId}'`);
  const playerDef = defs.actors.tryGet(WORLD_PLAYER.id);
  if (!playerDef) throw new Error(`world player definition missing '${WORLD_PLAYER.id}'`);
  const player = createActor({ id: 'player', def: playerDef, pos: initial.def.spawn });
  if (initial.field) activateFieldScene(initial, player);
  else addActor(initial.world, player);

  const runtime = createSceneRuntime(catalog);
  const sim = initial.field ? initial.field.sim : createSimulation(initial.world, initial.pipe);
  const session: WorldSession = {
    defs: initial.defs,
    catalog,
    runtime,
    scenes,
    currentSceneId: initial.def.id,
    world: initial.world,
    sim,
    pipe: initial.pipe,
    player,
    targets: [...initial.targets],
    attackCooldownMs: 0,
    lastTransition: '',
    flags: { playerDead: false, won: initial.field?.flags.won ?? false },
    chunkLoading: options.chunks ?? true,
    chunkRadius: options.chunkRadius ?? 1,
  };
  for (const instance of scenes.values()) syncActorOrder(instance);
  initializeChunkLoading(session);
  return session;
}

function syncActorOrder(instance: WorldSceneInstance): void {
  const known = new Set(instance.actorOrder);
  for (const id of instance.world.actors.keys()) {
    if (!known.has(id)) {
      instance.actorOrder.push(id);
      known.add(id);
    }
  }
}

function reorderWorldActors(instance: WorldSceneInstance): void {
  const order = new Map(instance.actorOrder.map((id, index) => [id, index]));
  const entries = [...instance.world.actors.entries()];
  entries.sort((a, b) => (order.get(a[0]) ?? Number.MAX_SAFE_INTEGER) - (order.get(b[0]) ?? Number.MAX_SAFE_INTEGER));
  instance.world.actors = new Map(entries);
}

/**
 * Move one actor out of the live world without losing its identity. The object stays
 * in `suspendedActors`, so scene targets and the legacy boss controller can keep their
 * references while the actor is not simulated. View adapters may still render its
 * retained state for the complete playground diorama.
 */
function suspendActor(instance: WorldSceneInstance, actor: Actor): void {
  if (actor.id === 'player' || instance.suspendedActors.has(actor.id)) return;

  // A summon belongs to its owner's lifecycle. If an owner is unloaded, suspend its
  // summons too instead of letting tickSummons interpret them as missing actors.
  const registry = instance.world.summons;
  if (registry) {
    for (const inst of [...registry.byId.values()]) {
      if (inst.ownerId !== actor.id) continue;
      const summoned = instance.world.actors.get(inst.id);
      if (summoned && summoned.id !== actor.id) suspendActor(instance, summoned);
    }
  }

  const savedSummon = registry?.byId.get(actor.id);
  if (registry && savedSummon) {
    instance.suspendedSummons.set(actor.id, savedSummon);
    registry.byId.delete(actor.id);
  }

  if (instance.world.pulls?.length) {
    const moving = instance.world.pulls.filter((pull) => pull.sourceId === actor.id || pull.targetId === actor.id);
    instance.suspendedPulls.push(...moving);
    instance.world.pulls = instance.world.pulls.filter((pull) => !moving.includes(pull));
  }
  if (instance.world.knockbacks?.length) {
    const moving = instance.world.knockbacks.filter((knockback) => knockback.sourceId === actor.id || knockback.targetId === actor.id);
    instance.suspendedKnockbacks.push(...moving);
    instance.world.knockbacks = instance.world.knockbacks.filter((knockback) => !moving.includes(knockback));
  }
  if (instance.world.projectiles?.length) {
    const moving = instance.world.projectiles.filter((projectile) => projectile.sourceId === actor.id);
    instance.suspendedProjectiles.push(...moving);
    instance.world.projectiles = instance.world.projectiles.filter((projectile) => !moving.includes(projectile));
    if (instance.world.projectiles.length === 0) delete instance.world.projectiles;
  }

  removeActor(instance.world, actor.id);
  instance.suspendedActors.set(actor.id, actor);
}

function restoreSuspendedRegistries(instance: WorldSceneInstance): void {
  if (instance.suspendedSummons.size > 0 && !instance.world.summons) {
    instance.world.summons = { byId: new Map() };
  }
  const registry = instance.world.summons;
  if (registry) {
    for (const [id, inst] of [...instance.suspendedSummons]) {
      // Keep the record suspended until both ends of the relationship are live.
      if (!instance.world.actors.has(id) || !instance.world.actors.has(inst.ownerId)) continue;
      registry.byId.set(id, inst);
      instance.suspendedSummons.delete(id);
    }
  }

  const restoreEffects = <T extends PullState | KnockbackState>(
    suspended: T[],
    live: T[] | undefined,
    assign: (value: T[]) => void,
  ): void => {
    const remaining: T[] = [];
    const restored = [...(live ?? [])];
    for (const effect of suspended) {
      if (!instance.world.actors.has(effect.sourceId) || !instance.world.actors.has(effect.targetId)) {
        remaining.push(effect);
      } else {
        restored.push(effect);
      }
    }
    assign(restored);
    suspended.splice(0, suspended.length, ...remaining);
  };
  restoreEffects(instance.suspendedPulls, instance.world.pulls, (value) => { instance.world.pulls = value; });
  restoreEffects(instance.suspendedKnockbacks, instance.world.knockbacks, (value) => { instance.world.knockbacks = value; });

  const liveProjectiles = [...(instance.world.projectiles ?? [])];
  const remainingProjectiles: ProjectileInstance[] = [];
  for (const projectile of instance.suspendedProjectiles) {
    if (instance.world.actors.has(projectile.sourceId)) liveProjectiles.push(projectile);
    else remainingProjectiles.push(projectile);
  }
  instance.suspendedProjectiles = remainingProjectiles;
  if (liveProjectiles.length > 0) instance.world.projectiles = liveProjectiles;
  else delete instance.world.projectiles;
}

/** Recompute loaded chunks for the active scene and move actors across the boundary. */
export function updateWorldChunks(s: WorldSession): void {
  const instance = currentWorldScene(s);
  syncActorOrder(instance);
  if (!s.chunkLoading) {
    syncSceneAiControllers(instance);
    reorderWorldActors(instance);
    return;
  }
  updateChunkLoading(instance.chunks, s.player.pos, s.chunkRadius);

  // Reconcile by the current flag, not only by transition lists: a debug teleport,
  // an actor moved by content, or a restored snapshot can put an actor in a chunk
  // whose loaded flag did not change during this call.
  for (const actor of [...instance.world.actors.values()]) {
    if (actor.id === s.player.id || !instance.world.actors.has(actor.id)) continue;
    if (!chunkAt(instance.chunks, actor.pos).loaded) suspendActor(instance, actor);
  }
  for (const actor of [...instance.suspendedActors.values()]) {
    if (!chunkAt(instance.chunks, actor.pos).loaded) continue;
    const existing = instance.world.actors.get(actor.id);
    if (existing && existing !== actor) throw new Error(`updateWorldChunks: duplicate actor '${actor.id}'`);
    if (!existing) addActor(instance.world, actor);
    instance.suspendedActors.delete(actor.id);
  }
  restoreSuspendedRegistries(instance);
  syncSceneAiControllers(instance);
  reorderWorldActors(instance);
}

/** Initialize an all-unloaded map, then load only the initial player's neighbourhood. */
function initializeChunkLoading(s: WorldSession): void {
  if (!s.chunkLoading) return;
  const active = currentWorldScene(s);
  for (const instance of s.scenes.values()) {
    for (const chunk of instance.chunks.chunks.values()) chunk.loaded = false;
    for (const actor of [...instance.world.actors.values()]) {
      if (actor.id === s.player.id) {
        if (instance !== active) removeActor(instance.world, actor.id);
        continue;
      }
      suspendActor(instance, actor);
    }
  }
  updateWorldChunks(s);
}

/** Expire both live and chunk-suspended summon records on the shared scene clock. */
function expireSceneSummons(scene: WorldSceneInstance): void {
  const suspended = scene.suspendedSummons;
  if (suspended.size === 0) {
    expireSummons(scene.world, scene.defs, scene.pipe);
    return;
  }

  // summonRemove preview/apply is registry-driven. Temporarily merge suspended
  // records into the live registry so the same combat-event path can remove an
  // expired suspended actor, then put every surviving record back to suspended.
  const registry = ensureSummonRegistry(scene.world);
  for (const [id, inst] of suspended) {
    if (!registry.byId.has(id)) registry.byId.set(id, inst);
  }
  expireSummons(scene.world, scene.defs, scene.pipe);
  for (const [id, inst] of [...suspended]) {
    if (registry.byId.has(id)) {
      registry.byId.delete(id);
      suspended.set(id, inst);
      continue;
    }
    suspended.delete(id);
    const actor = scene.suspendedActors.get(id);
    if (actor) {
      actor.alive = false;
      actor.hp = 0;
      scene.suspendedActors.delete(id);
    }
  }
}

/**
 * Advance only status/DoT timers for an inactive scene. Movement, pursuit and pattern
 * casts stay paused, but absolute-time status lifecycle follows the shared session
 * clock just like summon and manual-deformation TTLs. A temporary combat view includes
 * suspended actors and the shared player so DoT uses the same source/target modifiers;
 * scene membership is unchanged and the player's timers are not advanced here.
 */
function advanceInactiveSceneStatuses(scene: WorldSceneInstance, elapsedMs: number, player: Actor): void {
  if (!(elapsedMs > 0)) return;
  const actorsById = new Map<string, Actor>();
  for (const actor of scene.world.actors.values()) actorsById.set(actor.id, actor);
  for (const actor of scene.suspendedActors.values()) {
    if (!actorsById.has(actor.id)) actorsById.set(actor.id, actor);
  }
  // The shared player is combat context only. The active simulation owns its timers.
  actorsById.set(player.id, player);
  const order = new Map(scene.actorOrder.map((id, index) => [id, index]));
  const actors = [...actorsById.values()]
    .filter((actor) => actor.id !== player.id && actor.alive && actor.components.statuses?.some((status) => status.remainingMs > 0))
    .sort((a, b) => {
      const ai = order.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const bi = order.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ai - bi || a.id.localeCompare(b.id);
    });
  if (actors.length === 0) return;

  // Resolve against a shallow combat view, not by loading suspended actors into the
  // scene. Actor objects are shared, so damage/status mutations persist, while the
  // scene's live/suspended membership and actor order remain untouched.
  const combatWorld: World = { ...scene.world, actors: new Map(actorsById) };
  // Use the same whole fixed steps as the active simulation. Subtracting two
  // floating-point clocks can otherwise turn one 60 Hz step into a slightly
  // shorter/longer step and emit a DoT tick on a different boundary.
  const rawSteps = elapsedMs / FIXED_STEP_MS;
  const nearestSteps = Math.round(rawSteps);
  const onFixedStepBoundary = nearestSteps > 0 && Math.abs(rawSteps - nearestSteps) < 1e-7;
  let wholeSteps = onFixedStepBoundary ? nearestSteps : Math.floor(rawSteps);
  let remaining = onFixedStepBoundary ? 0 : elapsedMs - wholeSteps * FIXED_STEP_MS;
  if (remaining < 0) remaining = 0;
  while (wholeSteps > 0 || remaining > 0) {
    const hasActiveStatus = actors.some((actor) =>
      actor.alive && actor.components.statuses?.some((status) => status.remainingMs > 0));
    if (!hasActiveStatus) break;
    const dtMs = wholeSteps > 0 ? FIXED_STEP_MS : Math.min(FIXED_STEP_MS, remaining);
    scene.world.timeMs += dtMs;
    combatWorld.timeMs = scene.world.timeMs;
    for (const actor of actors) {
      if (!actor.alive || !actor.components.statuses?.some((status) => status.remainingMs > 0)) continue;
      const ticks = collectDotTicks(actor, dtMs);
      for (const tick of ticks) scene.pipe.resolveEvent(combatWorld, tick);
      commitStatusTimers(actor, dtMs);
    }
    if (wholeSteps > 0) wholeSteps -= 1;
    else remaining -= dtMs;
  }
}

/**
 * Bring every inactive scene's status lifecycle up to the shared session clock.
 * The active scene is deliberately excluded: stepFixed/stepField already advanced
 * its statuses, so reconciling it here would apply DoT ticks twice.
 */
export function reconcileWorldSceneStatuses(s: WorldSession): void {
  const active = currentWorldScene(s);
  const now = s.world.timeMs;
  for (const scene of s.scenes.values()) {
    if (scene === active) continue;
    const elapsedMs = Math.max(0, now - scene.world.timeMs);
    advanceInactiveSceneStatuses(scene, elapsedMs, s.player);
    scene.world.timeMs = now;
  }
}

function syncSceneClocks(s: WorldSession): void {
  reconcileWorldSceneStatuses(s);
  for (const scene of s.scenes.values()) {
    expireSceneSummons(scene);
    // Manual deformation is scene-local, but its TTL follows the shared session
    // clock while the player is elsewhere. Expire it before the scene is shown again.
    if (scene.def.id === MANUAL_SCENE_ID) tickManualDeformation(scene.world);
  }
}

/** Leaving an active boss fight is a leash reset, just like leaving the old court. */
function disengageBossScene(scene: WorldSceneInstance): void {
  const field = scene.field;
  if (!field) return;
  const hasLiveFight = field.fight.armed || field.ctl.attack !== null || field.ctl.backgroundAttack !== null || field.ctl.transition !== null;
  if (hasLiveFight && isAlive(field.boss)) {
    field.fight.armed = false;
    field.fight.justReset = true;
    field.fight.lavaLaid = false;
    field.dodge.wasInDanger = false;
    resetBossFight(scene.world, field.ctl, scene.pipe);
  }
  field.flags.playerDead = !isAlive(field.player);
  field.flags.bossDead = !isAlive(field.boss);
  field.flags.won = field.flags.bossDead && !field.flags.playerDead;
}

function applyTransition(s: WorldSession, transition: SceneTransition): void {
  const previous = currentWorldScene(s);
  disengageBossScene(previous);
  if (previous.field) s.attackCooldownMs = previous.field.attackCooldownMs;
  removeActor(previous.world, s.player.id);
  cancelDodge(s.player);
  // A forced movement owned by the old scene must not follow the player through a
  // portal. Other scene actors and their world state remain untouched.
  clearPulls(previous.world);
  clearKnockbacks(previous.world);
  clearProjectiles(previous.world);
  previous.suspendedProjectiles.length = 0;
  previous.suspendedPulls.length = 0;
  previous.suspendedKnockbacks.length = 0;

  const next = s.scenes.get(transition.toSceneId);
  if (!next) throw new Error(`applyTransition: missing '${transition.toSceneId}'`);
  s.player.pos = { ...transition.spawn };
  invalidateActorGrid(s.world);
  s.player.vel = { x: 0, y: 0 };
  if (next.field) {
    next.field.attackCooldownMs = s.attackCooldownMs;
    activateFieldScene(next, s.player);
  } else {
    addActor(next.world, s.player);
  }
  syncSceneClocks(s);

  s.world = next.world;
  s.sim = next.field ? next.field.sim : createSimulation(next.world, next.pipe);
  s.currentSceneId = next.def.id;
  s.targets = next.targets;
  s.defs = next.defs;
  s.pipe = next.pipe;
  s.flags.playerDead = !isAlive(s.player);
  s.flags.won = next.field?.flags.won ?? false;
  s.lastTransition = `${previous.def.label} → ${next.def.label}`;
  updateWorldChunks(s);
}

/** Debug/save-adapter entry point for an explicit scene change. */
export function goToWorldScene(s: WorldSession, sceneId: string): void {
  const transition = enterScene(s.runtime, sceneId);
  applyTransition(s, transition);
}

function autoAttack(s: WorldSession): boolean {
  const autoCast = {
    world: s.world,
    defs: s.defs,
    pipe: s.pipe,
    player: s.player,
    attackCooldownMs: s.attackCooldownMs,
  };
  s.attackCooldownMs = syncSlashAutoCastCooldown(autoCast);
  const allowRanged = currentWorldScene(s).def.rangedAutoAttack === true;

  let melee: Actor | null = null;
  let ranged: Actor | null = null;
  let meleeDistance = Infinity;
  let rangedDistance = Infinity;
  const closer = (candidate: Actor, best: Actor | null, distance: number, bestDistance: number): boolean =>
    distance < bestDistance - 1e-9 || (best !== null && Math.abs(distance - bestDistance) <= 1e-9 && candidate.id < best.id);
  for (const target of s.targets) {
    if (!isAlive(target) || s.world.actors.get(target.id) !== target) continue;
    const distance = dist(s.player.pos, target.pos);
    if (distance <= WORLD_PLAYER_ATTACK_RANGE + s.player.radius + target.radius && closer(target, melee, distance, meleeDistance)) {
      melee = target;
      meleeDistance = distance;
    }
    if (allowRanged && distance <= FIELD_PLAYER_RANGED_RANGE + target.radius && closer(target, ranged, distance, rangedDistance)) {
      ranged = target;
      rangedDistance = distance;
    }
  }
  if (melee) {
    if (s.attackCooldownMs > 0) return false;
    const accepted = autoCastSlash(autoCast, melee.id);
    s.attackCooldownMs = autoCast.attackCooldownMs;
    return accepted;
  }
  return allowRanged && ranged !== null ? autoCastArcBolt(autoCast, ranged.id) : false;
}

/** Advance exactly one fixed simulation step, including scene and zone rules. */
export function stepWorldSession(s: WorldSession, commands: readonly InputCommand[]): void {
  updateWorldChunks(s);
  const active = currentWorldScene(s);
  if (active.field) {
    const field = active.field;
    field.player = s.player;
    field.attackCooldownMs = s.attackCooldownMs;
    stepField(field, commands);
    reconcileWorldSceneStatuses(s);
    s.attackCooldownMs = field.attackCooldownMs;
    s.flags.playerDead = field.flags.playerDead;
    s.flags.won = field.flags.won;
    updateWorldChunks(s);
    if (!isAlive(s.player) || s.flags.won) return;

    const sceneResult = tickScene(s.runtime, s.player.pos);
    if (sceneResult.transition) applyTransition(s, sceneResult.transition);
    return;
  }

  enqueueCommands(s.sim, commands);
  stepFixed(s.sim, FIXED_STEP_MS);
  reconcileWorldSceneStatuses(s);
  if (active.def.id === MANUAL_SCENE_ID) tickManualDeformation(s.world);
  // Regular scenes use simple pursuit plus each debug actor's own pattern controller.
  // Boss/elite arenas delegate to stepField so their fight/leash ownership stays
  // authoritative. A live telegraph/active cast roots only its owning actor.
  tickEnemyMovement(s.world, FIXED_STEP_MS, {
    canMove: (actor) => sceneEnemyCanMove(active, actor),
  });
  tickSceneAiControllers(active);
  tickPulls(s.world, FIXED_STEP_MS);
  tickKnockbacks(s.world, FIXED_STEP_MS);
  if (s.attackCooldownMs > 0) s.attackCooldownMs = Math.max(0, s.attackCooldownMs - FIXED_STEP_MS);

  if (!isAlive(s.player)) {
    s.flags.playerDead = true;
    updateWorldChunks(s);
    return;
  }

  const sceneResult = tickScene(s.runtime, s.player.pos);
  if (sceneResult.transition) {
    applyTransition(s, sceneResult.transition);
    s.flags.playerDead = !isAlive(s.player);
    return;
  }

  const instance = currentWorldScene(s);
  tickSceneZoneEffects({
    world: s.world,
    player: s.player,
    pipeline: s.pipe,
    zones: instance.def.zones ?? [],
    activeZoneIds: sceneResult.activeZoneIds,
    enteredZoneIds: sceneResult.enteredZoneIds,
    timers: instance.zoneTimers,
    dtMs: FIXED_STEP_MS,
    acquireSkill: (skillId) => {
      // Manual-range pads are automatic acquisition/reacquisition triggers. The
      // engine cap decides whether this entry grants a level or is capped.
      acquireSkill(s.player, s.defs, skillId);
    },
  });
  autoAttack(s);
  // Kept in the regular scene loop for future hazard/minion placements; the boss
  // arena delegates this to stepField so its original summon rules stay authoritative.
  tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  s.flags.playerDead = !isAlive(s.player);
  updateWorldChunks(s);
}
