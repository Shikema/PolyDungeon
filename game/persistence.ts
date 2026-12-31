// game/persistence.ts
// JSON-safe snapshots for the complete multi-scene session. Definitions, pipelines and
// DOM objects are intentionally not serialized: a fresh session supplies those
// immutable services, while every mutable gameplay value is restored from the snapshot.

import type { Actor } from '../engine/sim/actor.js';
import { createBossController, type BossController } from '../engine/sim/boss.js';
import type { FlowField } from '../engine/sim/flowfield.js';
import type { KnockbackState, PullState } from '../engine/sim/pulls.js';
import type { PerceptionState } from '../engine/sim/perception.js';
import type { SummonInstance } from '../engine/sim/summons.js';
import type { ProjectileInstance } from '../engine/core/projectile.js';
import type { Simulation } from '../engine/sim/simulation.js';
import type { AbilityActionInput, DodgeRequest } from '../engine/sim/input.js';
import {
  addActor,
  deserializeActor,
  deserializeWorld,
  removeActor,
  serializeActor,
  serializeWorld,
  type SerializedActor,
  type SerializedWorld,
  type World,
} from '../engine/sim/world.js';
import { createSimulation } from '../engine/sim/simulation.js';
import {
  deserializeChunkManager,
  serializeChunkManager,
  type SerializedChunkManager,
} from '../engine/sim/chunks.js';
import {
  deserializeSceneRuntime,
  serializeSceneRuntime,
  type SerializedSceneRuntime,
} from '../engine/sim/scene.js';
import type { SceneCatalog } from '../engine/core/scene.js';
import {
  createWorldSession,
  currentWorldScene,
  ensureSceneAiController,
  reconcileWorldSceneStatuses,
  updateWorldChunks,
  type WorldSceneInstance,
  type WorldSession,
} from './world.js';
import { ELITE_SCENE_ID, MANUAL_SCENE_ID, WORLD_SCENE_CATALOG } from './content/scenes.js';
import type { FieldSession } from './field.js';
import { tickManualDeformation } from './manual-deformation.js';
import { normalizeSkillset } from '../engine/sim/skillset.js';

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// Flow-field arrays use Infinity as a normal distance value. JSON turns that into
// null, so encode non-finite numbers explicitly to keep snapshots lossless.
type SavedNumber = number | 'Infinity' | '-Infinity' | 'NaN';

function saveNumber(value: number): SavedNumber {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return 'Infinity';
  if (value === -Infinity) return '-Infinity';
  return value;
}

function restoreNumber(value: SavedNumber): number {
  if (value === 'Infinity') return Infinity;
  if (value === '-Infinity') return -Infinity;
  if (value === 'NaN') return NaN;
  return value;
}

function saveFloatArray(values: Float32Array): SavedNumber[] {
  return Array.from(values, saveNumber);
}

function restoreFloatArray(values: SavedNumber[]): Float32Array {
  return Float32Array.from(values.map(restoreNumber));
}

export interface SavedFlowField {
  bounds: FlowField['bounds'];
  cellSize: number;
  cols: number;
  rows: number;
  navRadius: number;
  dist: SavedNumber[];
  distTarget: FlowField['distTarget'];
  builtAtMs: SavedNumber;
  buildCount: number;
  building: boolean;
  buildDist: SavedNumber[] | null;
  buildTarget: FlowField['buildTarget'];
  queue: number[];
  qHead: number;
  qTail: number;
}

function serializeFlowField(field: FlowField): SavedFlowField {
  return {
    bounds: { ...field.bounds },
    cellSize: field.cellSize,
    cols: field.cols,
    rows: field.rows,
    navRadius: field.navRadius,
    dist: saveFloatArray(field.dist),
    distTarget: field.distTarget ? { ...field.distTarget } : null,
    builtAtMs: saveNumber(field.builtAtMs),
    buildCount: field.buildCount,
    building: field.building,
    buildDist: field.buildDist ? saveFloatArray(field.buildDist) : null,
    buildTarget: field.buildTarget ? { ...field.buildTarget } : null,
    queue: Array.from(field.queue),
    qHead: field.qHead,
    qTail: field.qTail,
  };
}

function deserializeFlowField(saved: SavedFlowField): FlowField {
  return {
    bounds: { ...saved.bounds },
    cellSize: saved.cellSize,
    cols: saved.cols,
    rows: saved.rows,
    navRadius: saved.navRadius,
    dist: restoreFloatArray(saved.dist),
    distTarget: saved.distTarget ? { ...saved.distTarget } : null,
    builtAtMs: restoreNumber(saved.builtAtMs),
    buildCount: saved.buildCount,
    building: saved.building,
    buildDist: saved.buildDist ? restoreFloatArray(saved.buildDist) : null,
    buildTarget: saved.buildTarget ? { ...saved.buildTarget } : null,
    queue: Int32Array.from(saved.queue),
    qHead: saved.qHead,
    qTail: saved.qTail,
  };
}

/** World data plus the optional runtime registries attached by sim modules. */
export interface SavedWorld extends SerializedWorld {
  slippery?: boolean;
  summons?: SummonInstance[];
  pulls?: PullState[];
  knockbacks?: KnockbackState[];
  perception?: PerceptionState;
  flowField?: SavedFlowField;
}

export function serializeWorldState(world: World): SavedWorld {
  const saved = serializeWorld(world) as SavedWorld;
  if (world.slippery !== undefined) saved.slippery = world.slippery;
  if (world.summons) saved.summons = cloneJson([...world.summons.byId.values()]);
  if (world.pulls) saved.pulls = cloneJson(world.pulls);
  if (world.knockbacks) saved.knockbacks = cloneJson(world.knockbacks);
  if (world.perception) saved.perception = cloneJson(world.perception);
  if (world.flowField) saved.flowField = serializeFlowField(world.flowField);
  // actorGrid is a rebuildable spatial cache, not gameplay state.
  return saved;
}

export function deserializeWorldState(saved: SavedWorld): World {
  const world = deserializeWorld(saved);
  if (saved.slippery !== undefined) world.slippery = saved.slippery;
  if (saved.summons) world.summons = { byId: new Map(saved.summons.map((inst) => [inst.id, cloneJson(inst)])) };
  if (saved.pulls) world.pulls = cloneJson(saved.pulls);
  if (saved.knockbacks) world.knockbacks = cloneJson(saved.knockbacks);
  if (saved.perception) world.perception = cloneJson(saved.perception);
  if (saved.flowField) world.flowField = deserializeFlowField(saved.flowField);
  return world;
}

export interface SavedSimulation {
  paused: boolean;
  accumulatorMs: number;
  pendingMoves: Array<[string, { moveX: number; moveY: number }]>;
  pendingActions: Array<{ actorId: string; action: AbilityActionInput }>;
  /** Optional for backwards-compatible reading of pre-dodge snapshots. */
  pendingDodges?: DodgeRequest[];
}

export function serializeSimulationState(sim: Simulation): SavedSimulation {
  return {
    paused: sim.paused,
    accumulatorMs: sim.accumulatorMs,
    pendingMoves: [...sim.pendingMoves].map(([id, move]) => [id, { ...move }]),
    pendingActions: cloneJson(sim.pendingActions),
    pendingDodges: cloneJson(sim.pendingDodges),
  };
}

export function restoreSimulationState(sim: Simulation, saved: SavedSimulation): void {
  sim.paused = saved.paused;
  sim.accumulatorMs = saved.accumulatorMs;
  sim.pendingMoves = new Map(saved.pendingMoves.map(([id, move]) => [id, { ...move }]));
  sim.pendingActions = cloneJson(saved.pendingActions);
  sim.pendingDodges = cloneJson(saved.pendingDodges ?? []);
}

/** Controller configuration is supplied by the fresh field; mutable state is saved. */
export type SavedBossController = Omit<BossController, 'defs' | 'patternIds'> & {
  /** Older snapshots predate content-owned pattern allow-lists. */
  patternIds?: string[] | null;
};

function serializeController(controller: BossController): SavedBossController {
  const { defs: _defs, ...state } = controller;
  return cloneJson(state);
}

function restoreController(controller: BossController, saved: SavedBossController): void {
  // `defs` is deliberately absent from SavedBossController and remains the fresh
  // field's immutable definition set, even if an input JSON contains an extra key.
  const defs = controller.defs;
  Object.assign(controller, cloneJson(saved));
  controller.defs = defs;
}

export interface SavedFieldState {
  playerId: string;
  targetIds: string[];
  bossId: string;
  controller: SavedBossController;
  zoneTimers: number[];
  attackCooldownMs: number;
  fight: FieldSession['fight'];
  dodge: FieldSession['dodge'];
  flags: FieldSession['flags'];
  sim: SavedSimulation;
}

function serializeFieldState(field: FieldSession): SavedFieldState {
  return {
    playerId: field.player.id,
    targetIds: field.targets.map((target) => target.id),
    bossId: field.boss.id,
    controller: serializeController(field.ctl),
    zoneTimers: [...field.zoneTimers],
    attackCooldownMs: field.attackCooldownMs,
    fight: cloneJson(field.fight),
    dodge: cloneJson(field.dodge),
    flags: cloneJson(field.flags),
    sim: serializeSimulationState(field.sim),
  };
}

function actorMap(instance: WorldSceneInstance): Map<string, Actor> {
  const result = new Map<string, Actor>(instance.suspendedActors);
  for (const actor of instance.world.actors.values()) result.set(actor.id, actor);
  return result;
}

function restoreFieldState(instance: WorldSceneInstance, saved: SavedFieldState, player: Actor): void {
  const field = instance.field;
  if (!field) throw new Error(`restoreFieldState: scene '${instance.def.id}' has no field`);
  const actors = actorMap(instance);
  const findActor = (id: string): Actor => {
    const actor = actors.get(id);
    if (!actor) throw new Error(`restoreFieldState: missing actor '${id}'`);
    return actor;
  };
  field.world = instance.world;
  field.player = player;
  field.targets = saved.targetIds.map(findActor);
  field.boss = findActor(saved.bossId);
  restoreController(field.ctl, saved.controller);
  field.zoneTimers = [...saved.zoneTimers];
  field.attackCooldownMs = saved.attackCooldownMs;
  field.fight = cloneJson(saved.fight);
  field.dodge = cloneJson(saved.dodge);
  field.flags = cloneJson(saved.flags);
  field.sim = createSimulation(instance.world, field.pipe);
  restoreSimulationState(field.sim, saved.sim);
  instance.targets = field.targets;
  instance.zoneTimers = field.zoneTimers;
}

export interface SavedSceneState {
  world: SavedWorld;
  targetIds: string[];
  /** Scene-owned ordinary/debug pattern controllers; absent in older snapshots. */
  aiControllers?: Array<{ actorId: string; controller: SavedBossController }>;
  actorOrder: string[];
  suspendedActors: SerializedActor[];
  suspendedSummons: SummonInstance[];
  suspendedPulls: PullState[];
  suspendedKnockbacks: KnockbackState[];
  /** Optional for snapshots written before projectile suspension support. */
  suspendedProjectiles?: ProjectileInstance[];
  chunks: SerializedChunkManager;
  zoneTimers: number[];
  field?: SavedFieldState;
}

function serializeSceneState(instance: WorldSceneInstance): SavedSceneState {
  return {
    world: serializeWorldState(instance.world),
    targetIds: instance.targets.map((target) => target.id),
    aiControllers: [...instance.aiControllers.entries()].map(([actorId, controller]) => ({
      actorId,
      controller: serializeController(controller),
    })),
    actorOrder: [...instance.actorOrder],
    suspendedActors: [...instance.suspendedActors.values()].map(serializeActor),
    suspendedSummons: cloneJson([...instance.suspendedSummons.values()]),
    suspendedPulls: cloneJson(instance.suspendedPulls),
    suspendedKnockbacks: cloneJson(instance.suspendedKnockbacks),
    suspendedProjectiles: cloneJson(instance.suspendedProjectiles),
    chunks: serializeChunkManager(instance.chunks),
    zoneTimers: [...instance.zoneTimers],
    field: instance.field ? serializeFieldState(instance.field) : undefined,
  };
}

function restoreSceneState(instance: WorldSceneInstance, saved: SavedSceneState): void {
  instance.world = deserializeWorldState(saved.world);
  if (instance.def.id === MANUAL_SCENE_ID) tickManualDeformation(instance.world);
  instance.actorOrder = [...saved.actorOrder];
  instance.suspendedActors = new Map(
    saved.suspendedActors.map((savedActor) => {
      const actor = deserializeActor(savedActor);
      return [actor.id, actor];
    }),
  );
  instance.suspendedSummons = new Map(
    saved.suspendedSummons.map((inst) => [inst.id, cloneJson(inst)]),
  );
  instance.suspendedPulls = cloneJson(saved.suspendedPulls);
  instance.suspendedKnockbacks = cloneJson(saved.suspendedKnockbacks);
  instance.suspendedProjectiles = cloneJson(saved.suspendedProjectiles ?? []);
  instance.chunks = deserializeChunkManager(saved.chunks);
  instance.zoneTimers = [...saved.zoneTimers];

  // The shared player is restored separately and is never duplicated in an
  // inactive scene. It is inserted into the active world after all scenes load.
  removeActor(instance.world, 'player');
  instance.suspendedActors.delete('player');

  const actors = actorMap(instance);
  instance.aiControllers = new Map();
  if (!instance.field) {
    // Restore mutable controller state separately from immutable definitions. The
    // optional actor argument also supports controllers whose chunk is suspended.
    for (const entry of saved.aiControllers ?? []) {
      const actor = actors.get(entry.actorId);
      if (!actor) continue;
      const def = instance.defs.actors.tryGet(actor.defId);
      if (!def?.ai || (actor.kind !== 'enemy' && actor.kind !== 'boss' && actor.kind !== 'elite')) continue;
      const profile = def.ai.profile ?? 'basic';
      const patternIds = def.ai.patternIds ? [...def.ai.patternIds] : null;
      const controller = createBossController(instance.world, {
        bossId: actor.id,
        defs: instance.defs,
        actor,
        aiProfile: profile,
        patternIds: patternIds ?? undefined,
      });
      restoreController(controller, entry.controller);
      // Definitions own immutable AI configuration; snapshots restore mutable cast
      // and memory state, not a stale allow-list/profile from an older content version.
      controller.aiProfile = profile;
      controller.patternIds = patternIds;
      if (actor.kind === 'enemy' && !controller.phaseLess) actor.phase = controller.current;
      instance.aiControllers.set(actor.id, controller);
    }
    // Version-1 snapshots predate scene-owned AI controllers. Rehydrate those
    // controllers from fresh definitions instead of dropping their live behavior.
    for (const actor of actors.values()) ensureSceneAiController(instance, actor);
    instance.targets = saved.targetIds.map((id) => {
      const actor = actors.get(id);
      if (!actor) throw new Error(`restoreSceneState: missing target '${id}' in '${instance.def.id}'`);
      return actor;
    });
  }
}

export interface WorldSessionSnapshot {
  version: 1;
  currentSceneId: string;
  runtime: SerializedSceneRuntime;
  player: SerializedActor;
  scenes: Record<string, SavedSceneState>;
  sim: SavedSimulation;
  attackCooldownMs: number;
  lastTransition: string;
  flags: { playerDead: boolean; won: boolean };
  chunkLoading: boolean;
  chunkRadius: number;
}

/** Capture every scene, including actors currently suspended by chunk unloading. */
export function serializeWorldSession(session: WorldSession): WorldSessionSnapshot {
  updateWorldChunks(session);
  // A save is a shared-clock snapshot too. Reconcile inactive statuses before
  // capturing them, without advancing active-scene timers a second time.
  reconcileWorldSceneStatuses(session);
  const scenes: Record<string, SavedSceneState> = {};
  for (const [id, instance] of session.scenes) {
    if (instance.def.id === MANUAL_SCENE_ID) tickManualDeformation(instance.world);
    scenes[id] = serializeSceneState(instance);
  }
  return {
    version: 1,
    currentSceneId: session.currentSceneId,
    runtime: serializeSceneRuntime(session.runtime),
    player: serializeActor(session.player),
    scenes,
    sim: serializeSimulationState(session.sim),
    attackCooldownMs: session.attackCooldownMs,
    lastTransition: session.lastTransition,
    flags: cloneJson(session.flags),
    chunkLoading: session.chunkLoading,
    chunkRadius: session.chunkRadius,
  };
}

function canUseFreshAdditiveScene(sceneId: string, snapshot: WorldSessionSnapshot): boolean {
  // Version-1 saves predate the manual range and Q10 elite arena. Both are additive;
  // a missing scene is safe only when the old save was not already playing in it.
  return (sceneId === MANUAL_SCENE_ID || sceneId === ELITE_SCENE_ID)
    && snapshot.currentSceneId !== sceneId;
}

/** Detach the fresh field's placeholder player when an old save gains an inactive arena. */
function prepareFreshFieldScene(instance: WorldSceneInstance, player: Actor): void {
  const field = instance.field;
  if (!field) return;
  const placeholder = field.world.actors.get(field.player.id);
  if (placeholder && placeholder !== player) removeActor(field.world, placeholder.id);
  field.player = player;
  field.sim = createSimulation(field.world, field.pipe);
  field.flags.playerDead = !player.alive;
  field.flags.bossDead = !field.boss.alive;
  field.flags.won = field.flags.bossDead && !field.flags.playerDead;
}

/**
 * Restore into a fresh session with the same catalog. The snapshot deliberately does
 * not contain definitions or functions, so it is safe to JSON.stringify/parse.
 */
export function deserializeWorldSession(
  snapshot: WorldSessionSnapshot,
  catalog: SceneCatalog = WORLD_SCENE_CATALOG,
): WorldSession {
  if (snapshot.version !== 1) throw new Error(`deserializeWorldSession: unsupported version '${snapshot.version}'`);
  const session = createWorldSession(catalog, { chunks: false });
  const player = deserializeActor(snapshot.player);
  const savedIds = new Set(Object.keys(snapshot.scenes));
  const catalogIds = new Set(catalog.scenes.map((scene) => scene.id));
  for (const def of catalog.scenes) {
    if (!savedIds.has(def.id) && !canUseFreshAdditiveScene(def.id, snapshot)) {
      throw new Error(`deserializeWorldSession: missing scene '${def.id}'`);
    }
  }
  for (const id of savedIds) {
    if (!catalogIds.has(id)) throw new Error(`deserializeWorldSession: unknown scene '${id}'`);
  }

  for (const def of catalog.scenes) {
    const instance = session.scenes.get(def.id);
    const saved = snapshot.scenes[def.id];
    if (!instance || (!saved && !canUseFreshAdditiveScene(def.id, snapshot))) {
      throw new Error(`deserializeWorldSession: missing scene '${def.id}'`);
    }
    if (saved) restoreSceneState(instance, saved);
  }

  const active = session.scenes.get(snapshot.currentSceneId);
  if (!active) throw new Error(`deserializeWorldSession: missing active scene '${snapshot.currentSceneId}'`);
  if (!active.world.actors.has(player.id)) addActor(active.world, player);

  for (const instance of session.scenes.values()) {
    if (!instance.field) continue;
    const savedScene = snapshot.scenes[instance.def.id];
    const saved = savedScene?.field;
    if (saved) {
      restoreFieldState(instance, saved, player);
    } else if (!savedScene) {
      // A fresh additive field scene has no snapshot to restore. Keep its new
      // controller/actor state and remove only the inactive placeholder player.
      prepareFreshFieldScene(instance, player);
    } else {
      throw new Error(`deserializeWorldSession: missing field state for '${instance.def.id}'`);
    }
  }

  session.runtime = deserializeSceneRuntime(catalog, snapshot.runtime);
  if (session.runtime.state.currentSceneId !== snapshot.currentSceneId) {
    throw new Error('deserializeWorldSession: currentSceneId and runtime disagree');
  }
  session.currentSceneId = snapshot.currentSceneId;
  session.world = active.world;
  session.sim = active.field ? active.field.sim : createSimulation(active.world, active.pipe);
  restoreSimulationState(session.sim, snapshot.sim);
  session.pipe = active.pipe;
  session.player = player;
  session.targets = active.targets;
  session.defs = active.defs;
  session.attackCooldownMs = snapshot.attackCooldownMs;
  if (active.field) active.field.attackCooldownMs = snapshot.attackCooldownMs;
  session.lastTransition = snapshot.lastTransition;
  session.flags = cloneJson(snapshot.flags);
  session.chunkLoading = snapshot.chunkLoading;
  session.chunkRadius = snapshot.chunkRadius;
  // Older snapshots may have inactive scene clocks from before per-step
  // reconciliation. Catch those scenes up once before restoring their registries.
  reconcileWorldSceneStatuses(session);
  normalizeSkillset(session.player, session.defs);
  updateWorldChunks(session);
  return session;
}

export function worldSessionToJSON(session: WorldSession): string {
  return JSON.stringify(serializeWorldSession(session));
}

export function worldSessionFromJSON(json: string, catalog: SceneCatalog = WORLD_SCENE_CATALOG): WorldSession {
  return deserializeWorldSession(JSON.parse(json) as WorldSessionSnapshot, catalog);
}
