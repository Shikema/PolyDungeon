// Seeded room-run adapter. It composes the existing MapSession rather than adding a
// second world/actor/combat engine. A transition creates a fresh room session, carries
// the canonical player and clocks forward, then drops the old room from this session.

import type { InputCommand } from '../engine/sim/input.js';
import type { HeroUnlockTracker } from './hero-unlocks.js';
import { isEnemyCombatKind } from '../engine/core/types.js';
import { createActor, isAlive, type Actor } from '../engine/sim/actor.js';
import { allocateSpawnId, removeActor } from '../engine/sim/world.js';
import { createRNG, type RNG } from '../engine/core/rng.js';
import {
  ABILITY_POOL_DEFAULT_OFFER_COUNT,
  eligibleAbilityCatalogEntries,
  generateAbilityOffers,
} from '../engine/core/ability-pool.js';
import { acquireSkill } from '../engine/sim/skillset.js';
import { cancelDodge } from '../engine/sim/dodge.js';
import { cancelAbilityCast } from '../engine/sim/abilities.js';
import { clearKnockbacks, clearPulls } from '../engine/sim/pulls.js';
import { clearProjectiles } from '../engine/sim/projectiles.js';
import { ensureSummonRegistry } from '../engine/sim/summons.js';
import { resetHeroEncounterState } from '../engine/sim/hero-passives.js';
import { clearCombatFeedback } from './combat-feedback.js';
import {
  addCanonicalMapActor,
  createMapSession,
  ensureMapSessionObservation,
  hasLivingMapEnemies,
  MAP_LOAD_RADIUS,
  registerMapTarget,
  setMapSessionChunkLoadRadius,
  stepMapSession,
  type MapPosition,
  type MapSession,
} from './map-session.js';
import { RUN_ROOM_MAP_DEFINITION, RUN_ROOM_SCALE } from './content/map.js';
import {
  ROOM_PRESETS,
  TUTORIAL_PRESET,
  makeRunDoors,
  roomActorSpecs,
  roomContent,
  roomTransitionChoices,
  runDoorEntrySpawn,
  roomPresetById,
  releaseRoomActorSpecs,
  RELEASE_MAX_ENEMIES,
  type RoomPreset,
} from './content/rooms.js';
import {
  cloneRunState,
  currentRunRoomReward,
  normalizeRunState,
  pendingRunRoomReward,
  type RunDoor,
  type RunDoorDirection,
  type RunRoomReward,
  type RunState,
} from './run-state.js';

export interface CreateRunOptions {
  seed?: number;
  /** Default remains the legacy authored-preset test adapter; production uses release. */
  mode?: 'test' | 'release';
  /** Optional shared meta-progress tracker for tests and session composition. */
  heroUnlocks?: HeroUnlockTracker;
}

export interface RunTransitionResult {
  ok: boolean;
  reason?: string;
  roomId?: string;
  presetId?: string;
  direction?: RunDoorDirection;
}

function roomId(seed: number, counter: number, presetId: string): string {
  return `room_${seed}_${counter}_${presetId}`;
}

function cloneDoors(doors: readonly RunDoor[]): RunDoor[] {
  return JSON.parse(JSON.stringify(doors)) as RunDoor[];
}

function emptyDoorOccupancy(doors: readonly RunDoor[]): Record<string, boolean> {
  return Object.fromEntries(doors.map((door) => [door.id, false]));
}

function initialRunState(seed: number, mode: 'test' | 'release'): RunState {
  const rng = createRNG(seed);
  const doors = makeRunDoors(RUN_ROOM_MAP_DEFINITION.bounds, RUN_ROOM_SCALE);
  const id = roomId(seed, 0, TUTORIAL_PRESET.id);
  return normalizeRunState({
    version: 1,
    mode,
    seed,
    rngState: rng.getState(),
    roomCounter: 0,
    currentRoomId: id,
    currentPresetId: TUTORIAL_PRESET.id,
    path: [id],
    visitedIds: [id],
    doorDirections: [],
    lockedDoors: { [id]: [] },
    doors,
    roomDoors: { [id]: cloneDoors(doors) },
    doorOccupancy: emptyDoorOccupancy(doors),
  });
}

function spawnRoomActors(
  session: MapSession,
  preset: RoomPreset,
  rng: RNG,
  roomNumber = 1,
  mode: 'test' | 'release' = 'test',
): void {
  const specs = mode === 'release' ? releaseRoomActorSpecs(preset, rng, roomNumber) : roomActorSpecs(preset, rng);
  if (mode === 'release') {
    session.world.enemySpawnLimit = RELEASE_MAX_ENEMIES;
    session.world.enemySpawned = 0;
  }
  for (const spec of specs) {
    const def = session.defs.actors.tryGet(spec.defId);
    if (!def) throw new Error(`room preset '${preset.id}' references missing actor '${spec.defId}'`);
    if (mode === 'release' && def.team === 'enemy' && isEnemyCombatKind(def.kind)
      && (session.world.enemySpawned ?? 0) >= RELEASE_MAX_ENEMIES) continue;
    const id = allocateSpawnId(session.world, spec.defId);
    const actor = createActor({ id, def, pos: spec.pos });
    if (spec.hpMultiplier !== undefined) {
      actor.maxHp *= spec.hpMultiplier;
      actor.hp = actor.maxHp;
      if (actor.components.enemyAI) actor.components.enemyAI.hpMultiplier = spec.hpMultiplier;
    }
    addCanonicalMapActor(session.main.world, session.main.map, actor);
    if (mode === 'release' && def.team === 'enemy' && isEnemyCombatKind(def.kind)) {
      session.world.enemySpawned = (session.world.enemySpawned ?? 0) + 1;
    }
    if (spec.target !== false && def.team === 'enemy') registerMapTarget(session, actor);
  }
}

/** Start a reproducible run at the tutorial room. */
export function createRunSession(options: CreateRunOptions | number = {}): MapSession {
  const seed = typeof options === 'number' ? options : options.seed ?? 20261230;
  const mode = typeof options === 'number' ? 'test' : options.mode ?? 'test';
  if (!Number.isFinite(seed)) throw new Error('run seed must be finite');
  const run = initialRunState(seed, mode);
  const session = createMapSession(
    roomContent(TUTORIAL_PRESET, run.currentRoomId, mode),
    seed,
    typeof options === 'number' ? {} : { heroUnlocks: options.heroUnlocks },
  );
  session.run = run;
  const rng = createRNG(seed);
  rng.setState(run.rngState);
  spawnRoomActors(session, TUTORIAL_PRESET, rng, run.roomCounter + 1, mode);
  run.rngState = rng.getState();
  ensureMapSessionObservation(session);
  return session;
}

/** Production entry point: release encounters with an authored tutorial opening. */
export function createReleaseRunSession(options: CreateRunOptions | number = {}): MapSession {
  return createRunSession(typeof options === 'number' ? { seed: options, mode: 'release' } : { ...options, mode: 'release' });
}

function ordinaryReleaseRoom(run: RunState): boolean {
  if (run.mode !== 'release') return false;
  const preset = ROOM_PRESETS.find((candidate) => candidate.id === run.currentPresetId);
  // Tutorial and mob rooms are ordinary combat encounters. Merchants have no
  // clear condition; boss/elite/combined rooms retain their special reward scope.
  return preset?.kind === 'tutorial' || preset?.kind === 'mob';
}

function roomRewardSeed(run: RunState): number {
  // A separate deterministic stream must not advance either the room-layout RNG
  // or the combat RNG. The room instance makes rewards differ between rooms while
  // remaining reproducible from the saved run seed and route.
  let hash = run.seed | 0;
  for (let index = 0; index < run.currentRoomId.length; index += 1) {
    hash = Math.imul(hash ^ run.currentRoomId.charCodeAt(index), 16777619);
  }
  return hash | 0;
}

/**
 * Materialize the current ordinary room's reward once. The offers are plain saved
 * snapshots; generating them never acquires a skill or changes world/layout RNG.
 * An empty eligible pool resolves immediately so a maxed roster cannot soft-lock.
 */
export function syncRoomReward(session: MapSession): RunRoomReward | undefined {
  const run = session.run;
  if (!run || session.stress || session.activeArenaId || !ordinaryReleaseRoom(run)) return undefined;
  const existing = currentRunRoomReward(run);
  if (existing) {
    if (existing.status === 'pending' && existing.offers.length === 0) existing.status = 'claimed';
    return existing;
  }
  if (!isAlive(session.player) || hasLivingMapEnemies(session)) return undefined;
  const offers = generateAbilityOffers(
    session.defs,
    session.player,
    createRNG(roomRewardSeed(run)),
    { count: ABILITY_POOL_DEFAULT_OFFER_COUNT },
  );
  const reward: RunRoomReward = {
    roomId: run.currentRoomId,
    offers,
    status: offers.length === 0 ? 'claimed' : 'pending',
  };
  run.roomReward = reward;
  return reward;
}

export interface RoomRewardClaimResult {
  ok: boolean;
  skillId?: string;
  level?: number;
  reason?: string;
}

/** Acquire exactly one offered next level through the existing owned-skill path. */
export function chooseRoomReward(session: MapSession, catalogId: string): RoomRewardClaimResult {
  const run = session.run;
  const reward = currentRunRoomReward(run);
  if (!run || run.mode !== 'release' || !reward || reward.status !== 'pending'
    || session.stress || session.activeArenaId) {
    return { ok: false, reason: 'no pending room reward' };
  }
  if (!isAlive(session.player)) return { ok: false, reason: 'the player is dead' };
  // A pending offer is only a snapshot of the earlier clear. Reinforcements or
  // debug summons must require another clear before inventory can be changed.
  if (hasLivingMapEnemies(session)) return { ok: false, reason: 'cannot claim a room reward while enemies are alive' };
  const offer = reward.offers.find((candidate) => candidate.catalogId === catalogId);
  if (!offer) return { ok: false, reason: 'offer is not part of this room reward' };
  const eligible = eligibleAbilityCatalogEntries(session.defs, session.player);
  if (!eligible.some((entry) => entry.id === offer.catalogId && entry.skillId === offer.skillId)) {
    return { ok: false, reason: 'offer is no longer eligible' };
  }
  const currentLevel = session.player.components.skillset?.skills[offer.skillId]?.level ?? 0;
  if (offer.level !== currentLevel + 1) {
    return { ok: false, reason: 'offer level is stale' };
  }
  const result = acquireSkill(session.player, session.defs, offer.skillId);
  if (!result.ok) return { ok: false, reason: result.reason ?? 'skill acquisition failed' };
  reward.status = 'claimed';
  return { ok: true, skillId: result.skillId, level: result.level };
}

export function isRunDoorLocked(run: RunState, doorId: string): boolean {
  return run.lockedDoors[run.currentRoomId]?.includes(doorId) === true;
}

function copyClockAndWorldState(from: MapSession, to: MapSession): void {
  to.world.timeMs = from.world.timeMs;
  to.world.tick = from.world.tick;
  to.world.nextSpawnIndex = from.world.nextSpawnIndex;
  to.world.rng.setState(from.world.rng.getState());
  to.map.timeMs = to.world.timeMs;
  to.map.tick = to.world.tick;
  to.sim.paused = from.sim.paused;
  to.sim.accumulatorMs = from.sim.accumulatorMs;
}

function positionWithZ(pos: MapPosition): MapPosition {
  return { x: pos.x, y: pos.y, ...(pos.z !== undefined ? { z: pos.z } : {}) };
}

function clearRunPlayerIntents(session: MapSession): void {
  const playerId = session.player.id;
  session.sim.pendingMoves.delete(playerId);
  session.sim.pendingActions = session.sim.pendingActions.filter((entry) => entry.actorId !== playerId);
  session.sim.pendingDodges = session.sim.pendingDodges.filter((entry) => entry.actorId !== playerId);
}

/** Drop the old room's live bodies and transient world effects, not just its view. */
function unloadPreviousRoom(session: MapSession): void {
  clearCombatFeedback(session);
  const world = session.world;
  for (const id of [...world.actors.keys()]) removeActor(world, id);
  session.map.actors.clear();
  clearProjectiles(world);
  clearPulls(world);
  clearKnockbacks(world);
  ensureSummonRegistry(world).byId.clear();
  clearRunPlayerIntents(session);
}

/** Adopt a fresh room while retaining the exact player object and retained arenas. */
function adoptRoomSession(
  session: MapSession,
  next: MapSession,
  run: RunState,
  arrival: { x: number; y: number },
): void {
  const player = session.player;
  const arenas = session.arenas;
  const attackCooldownMs = session.attackCooldownMs;
  const chunkLoadRadius = session.chunkLoadRadius ?? MAP_LOAD_RADIUS;
  const dodgeCooldownUntilMs = session.map.actors.get(player.id)?.dodgeCooldownUntilMs
    ?? player.components.dodge?.cooldownUntilMs
    ?? 0;

  // The fresh session's placeholder player is not part of the run. Replace it with
  // the exact canonical player object, then initialize its map body in the new room.
  removeActor(next.world, next.player.id);
  next.map.actors.delete(next.player.id);
  next.player = player;
  next.heroUnlocks = session.heroUnlocks;
  player.pos = { x: arrival.x, y: arrival.y, z: 0 } as typeof player.pos;
  player.vel = { x: 0, y: 0 };
  cancelDodge(player);
  cancelAbilityCast(player);
  resetHeroEncounterState(player);
  player.invulnerable = false;
  addCanonicalMapActor(next.world, next.map, player);
  const nextMapPlayer = next.map.actors.get(player.id);
  if (nextMapPlayer) nextMapPlayer.dodgeCooldownUntilMs = dodgeCooldownUntilMs;
  next.main.playerPos = positionWithZ(player.pos);
  next.main.attackCooldownMs = attackCooldownMs;
  next.attackCooldownMs = attackCooldownMs;
  next.flags = { playerDead: !isAlive(player), won: false };
  next.main.flags = { ...next.flags };
  next.arenas = arenas;
  next.activeArenaId = undefined;
  next.run = run;

  // No old room world/map remains reachable through the active session. Retained
  // boss/elite arenas are separate sessions and are intentionally preserved.
  unloadPreviousRoom(session);
  session.world = next.world;
  session.sim = next.sim;
  session.defs = next.defs;
  session.pipe = next.pipe;
  session.player = player;
  session.heroUnlocks = next.heroUnlocks;
  session.targets = next.targets;
  session.aiControllers = next.aiControllers;
  session.map = next.map;
  session.chunkTerrain = next.chunkTerrain;
  session.content = next.content;
  session.zoneRuntime = next.zoneRuntime;
  session.attackCooldownMs = attackCooldownMs;
  session.flags = next.flags;
  session.main = next.main;
  session.arenas = arenas;
  session.activeArenaId = undefined;
  setMapSessionChunkLoadRadius(session, chunkLoadRadius);
  session.run = run;
  delete session.stress;
  ensureMapSessionObservation(session);
}

/**
 * Choose a door directly (debug API or a physical entry edge). Every door in the
 * departed room is locked for the rest of the run, and the next preset/instance is
 * rolled from the run's own RNG so combat RNG is not perturbed by layout selection.
 */
export function chooseRunDoor(session: MapSession, direction: RunDoorDirection): RunTransitionResult {
  const run = session.run;
  if (!run || session.stress) return { ok: false, reason: 'no active room run' };
  if (session.activeArenaId) return { ok: false, reason: 'leave the retained arena before choosing a room door' };
  if (!isAlive(session.player) || session.sim.paused) return { ok: false, reason: 'the player cannot enter a door right now' };
  syncRoomReward(session);
  if (pendingRunRoomReward(run)) return { ok: false, reason: 'choose a room reward before leaving' };
  const door = run.doors.find((candidate) => candidate.direction === direction);
  if (!door) return { ok: false, reason: `unknown door direction '${direction}'` };
  if (isRunDoorLocked(run, door.id)) return { ok: false, reason: `door '${door.id}' is locked for this run` };
  if (hasLivingMapEnemies(session)) {
    return { ok: false, reason: 'cannot leave the current room while enemies are alive' };
  }

  const nextRun = cloneRunState(run);
  // A room reward belongs only to the room that produced it. The old room is
  // unloaded after this transition, so no stale choice can leak into the next one.
  delete nextRun.roomReward;
  const departedRoomId = nextRun.currentRoomId;
  // Leaving is irreversible: even the door used for the transition is locked in the
  // departed room's persistent record. The old room's live world is discarded below.
  nextRun.lockedDoors[departedRoomId] = nextRun.doors.map((candidate) => candidate.id);
  nextRun.roomDoors[departedRoomId] = cloneDoors(nextRun.doors);

  const rng = createRNG(nextRun.seed);
  rng.setState(nextRun.rngState);
  const currentPreset = roomPresetById(run.currentPresetId);
  const choices = ROOM_PRESETS.filter((preset) => preset.kind !== 'tutorial');
  const allowed = roomTransitionChoices(currentPreset);
  if (allowed.length === 0) return { ok: false, reason: 'no allowed next room preset' };
  // Keep the existing seeded choice whenever it is allowed. Only a forbidden
  // consecutive role (boss/merchant repeat or combined/combined) rerolls from
  // the canonical allowed list, so existing permitted routes remain stable.
  const selected = choices[rng.int(choices.length)];
  const preset = allowed.includes(selected) ? selected : allowed[rng.int(allowed.length)];
  nextRun.roomCounter += 1;
  const nextId = roomId(nextRun.seed, nextRun.roomCounter, preset.id);
  if (nextRun.visitedIds.includes(nextId)) throw new Error(`run room instance '${nextId}' was already visited`);
  nextRun.currentRoomId = nextId;
  nextRun.currentPresetId = preset.id;
  nextRun.path.push(nextId);
  nextRun.visitedIds.push(nextId);
  nextRun.doorDirections.push(direction);

  const next = createMapSession(
    roomContent(preset, nextId, nextRun.mode),
    nextRun.seed,
    { heroUnlocks: session.heroUnlocks },
  );
  copyClockAndWorldState(session, next);
  nextRun.doors = makeRunDoors(next.map.definition.bounds, RUN_ROOM_SCALE);
  nextRun.roomDoors[nextId] = cloneDoors(nextRun.doors);
  nextRun.lockedDoors[nextId] = [];
  nextRun.doorOccupancy = emptyDoorOccupancy(nextRun.doors);
  spawnRoomActors(next, preset, rng, nextRun.roomCounter + 1, nextRun.mode);
  nextRun.rngState = rng.getState();
  const arrival = runDoorEntrySpawn(nextRun.doors, direction, session.player.radius);
  adoptRoomSession(session, next, nextRun, arrival);
  return { ok: true, roomId: nextId, presetId: preset.id, direction };
}

/** Physical door entry uses an edge latch, not a continuous overlap trigger. */
export function tickRunSession(session: MapSession): RunTransitionResult | undefined {
  const run = session.run;
  if (!run || session.stress || session.activeArenaId || session.sim.paused || !isAlive(session.player)) return undefined;
  syncRoomReward(session);
  if (pendingRunRoomReward(run)) return undefined;
  const occupancy = { ...run.doorOccupancy };
  for (const door of run.doors) {
    const inside = session.player.pos.x >= door.rect.minX && session.player.pos.x <= door.rect.maxX
      && session.player.pos.y >= door.rect.minY && session.player.pos.y <= door.rect.maxY;
    const entered = inside && run.doorOccupancy[door.id] !== true;
    occupancy[door.id] = inside;
    if (entered && !isRunDoorLocked(run, door.id)) {
      run.doorOccupancy = occupancy;
      return chooseRunDoor(session, door.direction);
    }
  }
  run.doorOccupancy = occupancy;
  return undefined;
}

/** Ordinary fixed-step entry point for run sessions; non-run sessions retain the old path. */
export function stepRunSession(session: MapSession, commands: readonly InputCommand[]): void {
  ensureMapSessionObservation(session);
  stepMapSession(session, commands);
  if (session.run) tickRunSession(session);
  ensureMapSessionObservation(session);
}

/** Current authored preset metadata for views/debug adapters. */
export function currentRunPreset(session: MapSession): RoomPreset | undefined {
  return session.run ? roomPresetById(session.run.currentPresetId) : undefined;
}

/** Exposed for deterministic tests and debug tooling; actors remain canonical objects. */
export function runActor(session: MapSession, id: string): Actor | undefined {
  return session.world.actors.get(id);
}
