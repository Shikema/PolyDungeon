// game/map-persistence.ts
// Version-2 snapshots for the replacement map and retained boss/elite arenas.
// Version-1 SceneCatalog snapshots are not adapted: loadMapSessionJSON exposes an
// explicit reset result, and direct deserialization rejects them.

import type { Actor } from '../engine/sim/actor.js';
import { isEnemyCombatKind } from '../engine/core/types.js';
import { deserializeActor, serializeActor, serializeWorld, deserializeWorld, type SerializedActor } from '../engine/sim/world.js';
import type { World } from '../engine/sim/world.js';
import type { BossController } from '../engine/sim/boss.js';
import type { SerializedMap } from '../engine/core/map.js';
import { deserializeMap, serializeMapTerrain } from '../engine/sim/map.js';
import {
  createChunkTerrain,
  deserializeChunkTerrain,
  serializeChunkTerrain,
  type SerializedChunkTerrain,
} from '../engine/sim/chunks.js';
import type { SummonInstance } from '../engine/sim/summons.js';
import type { KnockbackState, PullState } from '../engine/sim/pulls.js';
import type { PerceptionState } from '../engine/sim/perception.js';
import type { AbilityActionInput, DodgeRequest } from '../engine/sim/input.js';
import { createSimulation } from '../engine/sim/simulation.js';
import { normalizeSkillset } from '../engine/sim/skillset.js';
import { normalizeHeroProgression, syncHeroProgression } from '../engine/sim/hero-progression.js';
import { createBossController } from '../engine/sim/boss.js';
import { addActor, removeActor } from '../engine/sim/world.js';
import {
  createMapSession,
  ensureMapSessionObservation,
  instrumentMapPipeline,
  mapAiControllerSettings,
  restoreCanonicalMapActor,
  restoreCanonicalMapActors,
  type MapArenaId,
  type MapPosition,
  type MapSession,
  type MapZoneRuntime,
} from './map-session.js';
import { createBossArena, createEliteArena, type FieldSession } from './field.js';
import { MAP_CONTENT, type MapContent } from './content/map.js';
import { ROOM_PRESETS, roomContent } from './content/rooms.js';
import { ROOM_ACTOR_DEFS } from './content/room-defs.js';
import { normalizeRunState, type RunState } from './run-state.js';

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface SavedWorld extends ReturnType<typeof serializeWorld> {
  slippery?: boolean;
  summons?: SummonInstance[];
  pulls?: PullState[];
  knockbacks?: KnockbackState[];
  perception?: PerceptionState;
}

export function serializeWorldState(world: World): SavedWorld {
  const saved = serializeWorld(world) as SavedWorld;
  if (world.slippery !== undefined) saved.slippery = world.slippery;
  if (world.summons) saved.summons = cloneJson([...world.summons.byId.values()]);
  if (world.pulls) saved.pulls = cloneJson(world.pulls);
  if (world.knockbacks) saved.knockbacks = cloneJson(world.knockbacks);
  if (world.perception) saved.perception = cloneJson(world.perception);
  return saved;
}

export function deserializeWorldState(saved: SavedWorld): World {
  const world = deserializeWorld(saved);
  if (saved.slippery !== undefined) world.slippery = saved.slippery;
  if (saved.summons) world.summons = { byId: new Map(saved.summons.map((instance) => [instance.id, cloneJson(instance)])) };
  if (saved.pulls) world.pulls = cloneJson(saved.pulls);
  if (saved.knockbacks) world.knockbacks = cloneJson(saved.knockbacks);
  if (saved.perception) world.perception = cloneJson(saved.perception);
  if (world.enemySpawnLimit !== undefined) {
    // Older release saves did not record the cumulative spawn counter. Count every
    // retained enemy body, including dead ones, as a conservative lower bound.
    let retainedEnemies = 0;
    for (const actor of world.actors.values()) {
      if (actor.team === 'enemy' && isEnemyCombatKind(actor.kind)) retainedEnemies += 1;
    }
    world.enemySpawned = Math.max(world.enemySpawned ?? 0, retainedEnemies);
  }
  // flowField is a rebuildable navigation cache, not authoritative gameplay state.
  return world;
}

function normalizeActorStatusCaps(actor: Actor, defs: MapSession['defs']): void {
  for (const status of actor.components.statuses ?? []) {
    const cap = defs.statuses.tryGet(status.statusId)?.maxStacks;
    if (cap !== undefined && status.stacks > cap) status.stacks = cap;
  }
}

function normalizeWorldStatusCaps(world: World, defs: MapSession['defs']): void {
  for (const actor of world.actors.values()) normalizeActorStatusCaps(actor, defs);
}

export interface SavedSimulation {
  paused: boolean;
  accumulatorMs: number;
  pendingMoves: Array<[string, { moveX: number; moveY: number }]>;
  pendingActions: Array<{ actorId: string; action: AbilityActionInput }>;
  pendingDodges?: DodgeRequest[];
}

export function serializeSimulationState(sim: MapSession['sim']): SavedSimulation {
  return {
    paused: sim.paused,
    accumulatorMs: sim.accumulatorMs,
    pendingMoves: [...sim.pendingMoves].map(([id, move]) => [id, { ...move }]),
    pendingActions: cloneJson(sim.pendingActions),
    pendingDodges: cloneJson(sim.pendingDodges),
  };
}

export function restoreSimulationState(sim: MapSession['sim'], saved: SavedSimulation): void {
  sim.paused = saved.paused;
  sim.accumulatorMs = saved.accumulatorMs;
  sim.pendingMoves = new Map(saved.pendingMoves.map(([id, move]) => [id, { ...move }]));
  sim.pendingActions = cloneJson(saved.pendingActions);
  sim.pendingDodges = cloneJson(saved.pendingDodges ?? []);
}

export type SavedBossController = Omit<BossController, 'defs' | 'patternIds'> & {
  patternIds?: string[] | null;
};

function serializeController(controller: BossController): SavedBossController {
  const { defs: _defs, ...state } = controller;
  return cloneJson(state);
}

function restoreController(controller: BossController, saved: SavedBossController): void {
  const defs = controller.defs;
  const patternIds = controller.patternIds;
  const randomPatternPool = controller.patternPool === 'boss';
  // Runtime attacks/memory are save state, but balance-relevant controller settings
  // belong to the current content profile. Reapply them after restoring so an old
  // snapshot cannot silently disable phases, recovery tempo, or parallel threats.
  const contentSettings = {
    phaseTriggers: controller.phaseTriggers,
    phaseTransitionMs: controller.phaseTransitionMs,
    recoveryScaleByPhase: controller.recoveryScaleByPhase,
    parallelThreats: controller.parallelThreats,
    echoEverySecondCast: controller.echoEverySecondCast,
    aiProfile: controller.aiProfile,
    phaseLess: controller.phaseLess,
    ...(controller.patternPool !== undefined ? { patternPool: controller.patternPool } : {}),
    ...(controller.patternCount !== undefined ? { patternCount: controller.patternCount } : {}),
  };
  Object.assign(controller, cloneJson(saved));
  Object.assign(controller, cloneJson(contentSettings));
  controller.defs = defs;
  // A rolled hybrid pool is itself encounter state: restoring a newly rolled subset
  // would change the fight even with the same world RNG. Legacy/content allow-lists
  // still follow the current definitions.
  controller.patternIds = randomPatternPool
    ? saved.patternIds ?? patternIds
    : patternIds ?? saved.patternIds ?? null;
}

export interface SavedMainState {
  world: SavedWorld;
  /** Terrain/debris state; canonical actor bodies share the serialized Actor records. */
  map: SerializedMap;
  /** Chunk ownership/loading is derived from the map definition and saved separately. */
  chunkTerrain?: SerializedChunkTerrain;
  /** Camera-driven neighbourhood; optional for early v2 snapshots. */
  chunkLoadRadius?: number;
  targetIds: string[];
  aiControllers: Array<{ actorId: string; controller: SavedBossController }>;
  zoneRuntime: MapZoneRuntime[];
  attackCooldownMs: number;
  playerPos: MapPosition;
  flags: { playerDead: boolean; won: boolean };
  sim: SavedSimulation;
}

export interface SavedArenaState {
  world: SavedWorld;
  targetIds: string[];
  bossId: string;
  controller: SavedBossController;
  zoneTimers: number[];
  attackCooldownMs: number;
  fight: FieldSession['fight'];
  dodge: FieldSession['dodge'];
  flags: FieldSession['flags'];
  rangedAutoAttack: boolean;
  sim: SavedSimulation;
}

export interface MapSessionSnapshot {
  version: 2;
  player: SerializedActor;
  main: SavedMainState;
  arenas: Partial<Record<MapArenaId, SavedArenaState>>;
  activeArenaId?: MapArenaId;
  /** Seeded room path/locks/layout RNG; optional for pre-run v2 snapshots. */
  run?: RunState;
  /** Authored content is plain data; optional for early v2 snapshots without it. */
  content?: MapContent;
}

/** Exclude the shared player from world arrays; it is saved exactly once at top level. */
function worldWithoutPlayer(world: World, playerId: string): World {
  const actors = new Map(world.actors);
  actors.delete(playerId);
  return { ...world, actors };
}

function saveMain(session: MapSession): SavedMainState {
  const main = session.main;
  return {
    world: serializeWorldState(worldWithoutPlayer(main.world, session.player.id)),
    map: serializeMapTerrain(main.map),
    ...(main.chunkTerrain ? { chunkTerrain: serializeChunkTerrain(main.chunkTerrain) } : {}),
    ...(session.chunkLoadRadius !== undefined ? { chunkLoadRadius: session.chunkLoadRadius } : {}),
    targetIds: main.targets.map((actor) => actor.id),
    aiControllers: [...main.aiControllers.entries()].map(([actorId, controller]) => ({
      actorId,
      controller: serializeController(controller),
    })),
    zoneRuntime: cloneJson(main.zoneRuntime),
    attackCooldownMs: main.attackCooldownMs,
    playerPos: cloneJson(main.playerPos),
    flags: cloneJson(main.flags),
    sim: serializeSimulationState(main.sim),
  };
}

function saveArena(field: FieldSession, playerId: string): SavedArenaState {
  return {
    world: serializeWorldState(worldWithoutPlayer(field.world, playerId)),
    targetIds: field.targets.map((actor) => actor.id),
    bossId: field.boss.id,
    controller: serializeController(field.ctl),
    zoneTimers: [...field.zoneTimers],
    attackCooldownMs: field.attackCooldownMs,
    fight: cloneJson(field.fight),
    dodge: cloneJson(field.dodge),
    flags: cloneJson(field.flags),
    rangedAutoAttack: field.rangedAutoAttack,
    sim: serializeSimulationState(field.sim),
  };
}

export function serializeMapSession(session: MapSession): MapSessionSnapshot {
  if (session.stress) {
    throw new Error('debug stress room is not a normal v2 save; exit the stress room first');
  }
  const arenas: Partial<Record<MapArenaId, SavedArenaState>> = {};
  for (const [id, field] of session.arenas) arenas[id] = saveArena(field, session.player.id);
  return {
    version: 2,
    player: serializeActor(session.player),
    main: saveMain(session),
    arenas,
    ...(session.activeArenaId ? { activeArenaId: session.activeArenaId } : {}),
    ...(session.run ? { run: cloneJson(session.run) } : {}),
    content: cloneJson(session.content),
  };
}

function findActor(world: World, id: string, context: string): Actor {
  const actor = world.actors.get(id);
  if (!actor) throw new Error(`${context}: missing actor '${id}'`);
  return actor;
}

function restoreMainControllers(session: MapSession, saved: SavedMainState): void {
  const world = session.main.world;
  const savedRngState = world.rng.getState();
  const controllers = new Map<string, BossController>();
  for (const entry of saved.aiControllers) {
    const actor = findActor(world, entry.actorId, 'restoreMainControllers');
    const def = session.main.defs.actors.tryGet(actor.defId);
    if (!def?.ai) continue;
    if (def.ai.profile === 'abilities' && def.ai.patternPool !== 'boss') {
      delete actor.components.ai;
      continue;
    }
    const controller = createBossController(world, {
      ...mapAiControllerSettings(actor, def),
      bossId: actor.id,
      defs: session.main.defs,
      actor,
      aiProfile: def.ai.profile === 'abilities' ? 'full' : def.ai.profile ?? 'basic',
      patternIds: entry.controller.patternIds ?? def.ai.patternIds,
      patternPool: def.ai.patternPool,
      patternCount: def.ai.patternCount,
    });
    restoreController(controller, entry.controller);
    actor.components.ai = { controllerId: actor.id };
    controllers.set(actor.id, controller);
  }
  session.main.aiControllers = controllers;
  // Creating a controller for a legacy save without a saved pool may roll once;
  // that construction must not consume the restored encounter's future RNG stream.
  world.rng.setState(savedRngState);
}

function restoreArena(id: MapArenaId, saved: SavedArenaState, player: Actor, session: MapSession): FieldSession {
  const field = id === 'boss' ? createBossArena(player) : createEliteArena(player);
  instrumentMapPipeline(field.pipe, session.heroUnlocks);
  const world = deserializeWorldState(saved.world);
  normalizeWorldStatusCaps(world, field.defs);
  removeActor(world, player.id);
  field.world = world;
  field.sim = createSimulation(world, field.pipe);
  restoreSimulationState(field.sim, saved.sim);
  field.targets = saved.targetIds.map((targetId) => findActor(world, targetId, `restoreArena(${id})`));
  field.boss = findActor(world, saved.bossId, `restoreArena(${id})`);
  field.player = player;
  restoreController(field.ctl, saved.controller);
  field.zoneTimers = [...saved.zoneTimers];
  field.attackCooldownMs = saved.attackCooldownMs;
  field.fight = cloneJson(saved.fight);
  field.dodge = cloneJson(saved.dodge);
  field.flags = cloneJson(saved.flags);
  field.rangedAutoAttack = saved.rangedAutoAttack;
  session.arenas.set(id, field);
  return field;
}

export function deserializeMapSession(snapshot: MapSessionSnapshot): MapSession {
  if (!snapshot || typeof snapshot !== 'object') throw new Error('deserializeMapSession: malformed snapshot');
  if (snapshot.version !== 2) {
    throw new Error(`deserializeMapSession: unsupported snapshot version '${String(snapshot.version)}'; v1 scene saves require a new game`);
  }
  const savedDefinition = snapshot.main.map?.definition;
  const run = snapshot.run;
  let baseContent: MapContent;
  if (snapshot.content) {
    baseContent = snapshot.content;
  } else if (run) {
    // Early run snapshots did not include scene-local content. Rebuild the authored
    // room instead of resurrecting MAP_CONTENT's test-range labels, zones or pit.
    const preset = ROOM_PRESETS.find((candidate) => candidate.id === run.currentPresetId);
    const fallback = preset
      ? roomContent(preset, run.currentRoomId, run.mode)
      : {
          ...MAP_CONTENT,
          zones: [],
          labels: [],
          obstacles: [],
          actorDefs: ROOM_ACTOR_DEFS,
        };
    baseContent = { ...fallback, definition: savedDefinition ?? fallback.definition };
  } else if (savedDefinition) {
    baseContent = { ...MAP_CONTENT, definition: savedDefinition };
  } else {
    baseContent = MAP_CONTENT;
  }
  // Early run snapshots did not necessarily include scene-local definitions. Add the
  // authored room registry without duplicating definitions in current snapshots.
  const content = run && !baseContent.actorDefs
    ? { ...baseContent, actorDefs: ROOM_ACTOR_DEFS }
    : baseContent;
  const session = createMapSession(content);
  if (snapshot.run) session.run = normalizeRunState(cloneJson(snapshot.run));
  const player = deserializeActor(snapshot.player);
  if (player.components.heroProgression) {
    normalizeHeroProgression(player.components.heroProgression, player);
    syncHeroProgression(player, session.defs);
  }
  const mainWorld = deserializeWorldState(snapshot.main.world);
  normalizeActorStatusCaps(player, session.defs);
  normalizeWorldStatusCaps(mainWorld, session.defs);
  removeActor(mainWorld, player.id);
  const mainMap = deserializeMap(snapshot.main.map);
  restoreCanonicalMapActors(mainWorld, mainMap);
  const chunkTerrain = snapshot.main.chunkTerrain
    ? deserializeChunkTerrain(snapshot.main.chunkTerrain, mainMap)
    : mainMap.definition.chunkSize !== undefined && mainMap.definition.cellsPerChunk !== undefined
      ? createChunkTerrain(mainMap, mainMap.definition.chunkSize, mainMap.definition.cellsPerChunk)
      : undefined;
  session.main.chunkTerrain = chunkTerrain;
  session.chunkTerrain = chunkTerrain;
  const savedChunkLoadRadius = snapshot.main.chunkLoadRadius;
  if (savedChunkLoadRadius !== undefined) {
    if (!Number.isFinite(savedChunkLoadRadius) || savedChunkLoadRadius < 0) {
      throw new Error('deserializeMapSession: invalid chunk load radius');
    }
    session.chunkLoadRadius = Math.floor(savedChunkLoadRadius);
  }

  session.main.world = mainWorld;
  session.main.map = mainMap;
  session.map = mainMap;
  session.main.defs = session.defs;
  session.main.pipe = session.pipe;
  session.main.sim = createSimulation(mainWorld, session.pipe);
  restoreSimulationState(session.main.sim, snapshot.main.sim);
  session.main.targets = snapshot.main.targetIds.map((id) => findActor(mainWorld, id, 'restoreMain'));
  session.main.zoneRuntime = cloneJson(snapshot.main.zoneRuntime);
  session.main.attackCooldownMs = snapshot.main.attackCooldownMs;
  session.main.playerPos = cloneJson(snapshot.main.playerPos);
  session.main.flags = cloneJson(snapshot.main.flags);
  restoreMainControllers(session, snapshot.main);

  for (const id of ['boss', 'elite'] as const) {
    const saved = snapshot.arenas[id];
    if (saved) restoreArena(id, saved, player, session);
  }
  if (snapshot.activeArenaId && !session.arenas.has(snapshot.activeArenaId)) {
    throw new Error(`deserializeMapSession: missing active arena '${snapshot.activeArenaId}'`);
  }

  session.player = player;
  if (snapshot.activeArenaId) {
    const field = session.arenas.get(snapshot.activeArenaId)!;
    addActor(field.world, player);
    field.player = player;
    session.activeArenaId = snapshot.activeArenaId;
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
  } else {
    restoreCanonicalMapActor(mainWorld, mainMap, player);
    session.activeArenaId = undefined;
    session.world = mainWorld;
    session.sim = session.main.sim;
    session.defs = session.main.defs;
    session.pipe = session.main.pipe;
    session.targets = session.main.targets;
    session.aiControllers = session.main.aiControllers;
    session.zoneRuntime = session.main.zoneRuntime;
    session.attackCooldownMs = session.main.attackCooldownMs;
    session.flags = { ...session.main.flags, playerDead: !player.alive || player.hp <= 0 };
  }
  session.main.flags = { playerDead: !player.alive || player.hp <= 0, won: session.main.flags.won };
  normalizeSkillset(player, session.main.defs);
  ensureMapSessionObservation(session);
  return session;
}

export function mapSessionToJSON(session: MapSession): string {
  return JSON.stringify(serializeMapSession(session));
}

export function mapSessionFromJSON(json: string): MapSession {
  return deserializeMapSession(JSON.parse(json) as MapSessionSnapshot);
}

export type MapSessionLoadResult =
  | { session: MapSession; version: 2; action: 'loaded' }
  | { session: MapSession; version: 1; action: 'reset' };

/**
 * Explicit save-policy entry point. Version-1 scene snapshots are never migrated or
 * accepted as v2: the caller chooses the reset policy and receives a fresh session.
 * Malformed and unknown newer versions remain hard errors.
 */
export function loadMapSessionJSON(json: string): MapSessionLoadResult {
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('loadMapSessionJSON: malformed snapshot');
  }
  const version = (value as { version?: unknown }).version;
  if (version === 1) return { session: createMapSession(), version: 1, action: 'reset' };
  if (version !== 2) {
    throw new Error(`loadMapSessionJSON: unsupported snapshot version '${String(version)}'`);
  }
  return { session: deserializeMapSession(value as MapSessionSnapshot), version: 2, action: 'loaded' };
}
