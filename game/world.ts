// game/world.ts
// Browser-independent session for the multi-scene map. Each regular scene keeps its
// own World and actors; the player is transferred between them through portals.
// The legacy boss court is a scene backed by the original FieldSession, so its AI,
// phases, summons and leash rules remain intact. All combat uses the combat pipeline.

import { createDefinitionSet, type DefinitionSet } from '../engine/core/definitions.js';
import type { CombatPipeline } from '../engine/core/combat-contracts.js';
import { createCombatPipeline } from '../engine/core/combat.js';
import { damageEvent } from '../engine/core/events.js';
import { dist } from '../engine/core/math.js';
import type { InputCommand } from '../engine/sim/input.js';
import { createActor, isAlive, type Actor } from '../engine/sim/actor.js';
import { addActor, createWorld, removeActor, type World } from '../engine/sim/world.js';
import { createSimulation, enqueueCommands, stepFixed, FIXED_STEP_MS, type Simulation } from '../engine/sim/simulation.js';
import { tickPulls, tickKnockbacks, clearPulls, clearKnockbacks } from '../engine/sim/pulls.js';
import { ensureSummonRegistry, tickSummons } from '../engine/sim/summons.js';
import { resetBossFight } from '../engine/sim/boss.js';
import { tickSceneZoneEffects } from '../engine/sim/scene-effects.js';
import {
  createSceneRuntime,
  enterScene,
  tickScene,
  type SceneRuntime,
  type SceneTransition,
} from '../engine/sim/scene.js';
import { validateSceneCatalog, type SceneCatalog, type SceneDef } from '../engine/core/scene.js';
import { createBossArena, stepField, type FieldSession } from './field.js';
import {
  BOSS_SCENE_ID,
  WORLD_ACTOR_DEFS,
  WORLD_ABILITIES,
  WORLD_PLAYER,
  WORLD_PLAYER_ATTACK_RANGE,
  WORLD_SCENE_CATALOG,
  WORLD_SLASH_COOLDOWN_MS,
  WORLD_STATUSES,
} from './content/scenes.js';

export interface WorldSceneInstance {
  def: SceneDef;
  world: World;
  /** Enemy actors placed in this scene; their state survives scene transitions. */
  targets: Actor[];
  /** Per-zone effect timers, index-aligned with def.zones. */
  zoneTimers: number[];
  /** Definitions and pipeline used by this scene (the boss arena has its own set). */
  defs: DefinitionSet;
  pipe: CombatPipeline;
  /** Optional legacy boss-arena delegate. */
  field?: FieldSession;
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
}

export function currentWorldScene(s: WorldSession): WorldSceneInstance {
  const scene = s.scenes.get(s.currentSceneId);
  if (!scene) throw new Error(`currentWorldScene: missing '${s.currentSceneId}'`);
  return scene;
}

function makeSceneInstances(catalog: SceneCatalog, defs: DefinitionSet, pipe: CombatPipeline): Map<string, WorldSceneInstance> {
  const scenes = new Map<string, WorldSceneInstance>();
  catalog.scenes.forEach((def, sceneIndex) => {
    const world = createWorld({
      seed: 20261231 + sceneIndex * 7919,
      bounds: def.bounds,
      obstacles: def.obstacles,
    });
    ensureSummonRegistry(world);
    const targets: Actor[] = [];
    (def.actors ?? []).forEach((placement, actorIndex) => {
      const actorDef = defs.actors.tryGet(placement.defId);
      if (!actorDef) throw new Error(`scene actor definition missing '${placement.defId}'`);
      const id = placement.id ?? `${def.id}_${placement.defId}_${actorIndex}`;
      const actor = createActor({ id, def: actorDef, pos: placement.pos });
      addActor(world, actor);
      if (actor.team === 'enemy') targets.push(actor);
    });
    scenes.set(def.id, { def, world, targets, zoneTimers: (def.zones ?? []).map(() => 0), defs, pipe });
  });
  return scenes;
}

/** Attach the original boss session to its catalog scene without duplicating actors. */
function prepareBossScene(instance: WorldSceneInstance): void {
  const field = createBossArena();
  instance.field = field;
  instance.world = field.world;
  instance.targets = field.targets;
  instance.zoneTimers = field.zoneTimers;
  instance.defs = field.defs;
  instance.pipe = field.pipe;
}

/** Transfer the shared player into a boss scene, replacing its inactive placeholder. */
function activateBossScene(instance: WorldSceneInstance, player: Actor): void {
  const field = instance.field;
  if (!field) return;
  const placeholder = field.world.actors.get(field.player.id);
  if (placeholder && placeholder !== player) removeActor(field.world, placeholder.id);
  field.player = player;
  if (!field.world.actors.has(player.id)) addActor(field.world, player);
  field.sim = createSimulation(field.world, field.pipe);
  field.flags.playerDead = !isAlive(player);
  field.flags.bossDead = !isAlive(field.boss);
  field.flags.won = field.flags.bossDead && !field.flags.playerDead;
}

export function createWorldSession(catalog: SceneCatalog = WORLD_SCENE_CATALOG): WorldSession {
  const catalogErrors = validateSceneCatalog(catalog);
  if (catalogErrors.length) throw new Error(`world content invalid: ${catalogErrors.join('; ')}`);

  const defs = createDefinitionSet();
  for (const status of WORLD_STATUSES) defs.statuses.register(status);
  for (const ability of WORLD_ABILITIES) defs.abilities.register(ability);
  for (const actor of WORLD_ACTOR_DEFS) defs.actors.register(actor);
  const referenceErrors = defs.validateReferences();
  for (const scene of catalog.scenes) {
    for (const placement of scene.actors ?? []) {
      if (!defs.actors.has(placement.defId)) referenceErrors.push(`scene '${scene.id}' actor '${placement.defId}' is not registered`);
    }
    for (const zone of scene.zones ?? []) {
      if (zone.kind === 'status' && zone.statusId && !defs.statuses.has(zone.statusId)) {
        referenceErrors.push(`scene '${scene.id}' zone '${zone.id}' status '${zone.statusId}' is not registered`);
      }
    }
  }
  if (referenceErrors.length) throw new Error(`world references invalid: ${referenceErrors.join('; ')}`);

  const pipe = createCombatPipeline({ definitions: defs });
  const scenes = makeSceneInstances(catalog, defs, pipe);
  for (const scene of catalog.scenes) {
    if (scene.id === BOSS_SCENE_ID) prepareBossScene(scenes.get(scene.id)!);
  }

  const initial = scenes.get(catalog.initialSceneId);
  if (!initial) throw new Error(`createWorldSession: missing initial scene '${catalog.initialSceneId}'`);
  const playerDef = defs.actors.tryGet(WORLD_PLAYER.id);
  if (!playerDef) throw new Error(`world player definition missing '${WORLD_PLAYER.id}'`);
  const player = createActor({ id: 'player', def: playerDef, pos: initial.def.spawn });
  if (initial.field) activateBossScene(initial, player);
  else addActor(initial.world, player);

  const runtime = createSceneRuntime(catalog);
  const sim = createSimulation(initial.world, initial.pipe);
  return {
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
  };
}

function syncSceneClocks(s: WorldSession): void {
  const now = s.world.timeMs;
  for (const scene of s.scenes.values()) scene.world.timeMs = now;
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
    resetBossFight(scene.world, field.ctl);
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
  // A forced movement owned by the old scene must not follow the player through a
  // portal. Other scene actors and their world state remain untouched.
  clearPulls(previous.world);
  clearKnockbacks(previous.world);

  const next = s.scenes.get(transition.toSceneId);
  if (!next) throw new Error(`applyTransition: missing '${transition.toSceneId}'`);
  s.player.pos = { ...transition.spawn };
  s.player.vel = { x: 0, y: 0 };
  if (next.field) {
    next.field.attackCooldownMs = s.attackCooldownMs;
    activateBossScene(next, s.player);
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
}

/** Debug/save-adapter entry point for an explicit scene change. */
export function goToWorldScene(s: WorldSession, sceneId: string): void {
  const transition = enterScene(s.runtime, sceneId);
  applyTransition(s, transition);
}

function autoAttack(s: WorldSession): boolean {
  if (s.attackCooldownMs > 0) return false;
  const ability = s.defs.abilities.tryGet('slash');
  if (!ability) return false;
  let best: Actor | null = null;
  let bestDistance = Infinity;
  for (const target of s.targets) {
    if (!isAlive(target)) continue;
    const distance = dist(s.player.pos, target.pos);
    if (distance <= WORLD_PLAYER_ATTACK_RANGE + s.player.radius + target.radius && distance < bestDistance) {
      best = target;
      bestDistance = distance;
    }
  }
  if (!best) return false;
  s.pipe.resolveEvent(
    s.world,
    damageEvent({
      sourceId: s.player.id,
      targetId: best.id,
      damageType: ability.damageType,
      element: ability.element,
      amount: ability.baseAmount,
      abilityId: ability.id,
    }),
  );
  s.attackCooldownMs = WORLD_SLASH_COOLDOWN_MS;
  return true;
}

/** Advance exactly one fixed simulation step, including scene and zone rules. */
export function stepWorldSession(s: WorldSession, commands: readonly InputCommand[]): void {
  const active = currentWorldScene(s);
  if (active.field) {
    const field = active.field;
    field.player = s.player;
    field.attackCooldownMs = s.attackCooldownMs;
    stepField(field, commands);
    s.attackCooldownMs = field.attackCooldownMs;
    s.flags.playerDead = field.flags.playerDead;
    s.flags.won = field.flags.won;
    if (!isAlive(s.player) || s.flags.won) return;

    const sceneResult = tickScene(s.runtime, s.player.pos);
    if (sceneResult.transition) applyTransition(s, sceneResult.transition);
    return;
  }

  enqueueCommands(s.sim, commands);
  stepFixed(s.sim, FIXED_STEP_MS);
  tickPulls(s.world, FIXED_STEP_MS);
  tickKnockbacks(s.world, FIXED_STEP_MS);
  if (s.attackCooldownMs > 0) s.attackCooldownMs = Math.max(0, s.attackCooldownMs - FIXED_STEP_MS);

  if (!isAlive(s.player)) {
    s.flags.playerDead = true;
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
    timers: instance.zoneTimers,
    dtMs: FIXED_STEP_MS,
  });
  autoAttack(s);
  // Kept in the regular scene loop for future hazard/minion placements; the boss
  // arena delegates this to stepField so its original summon rules stay authoritative.
  tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  s.flags.playerDead = !isAlive(s.player);
}
