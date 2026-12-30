// game/world.ts
// Browser-independent session for the replacement multi-scene map. Each scene keeps
// its own World and actors; the player is transferred between them through portals.
// All damage and status effects use the existing combat pipeline.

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
import { tickSceneZoneEffects } from '../engine/sim/scene-effects.js';
import {
  createSceneRuntime,
  enterScene,
  tickScene,
  type SceneRuntime,
  type SceneTransition,
} from '../engine/sim/scene.js';
import { validateSceneCatalog, type SceneCatalog, type SceneDef } from '../engine/core/scene.js';
import {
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

function makeSceneInstances(catalog: SceneCatalog, defs: DefinitionSet): Map<string, WorldSceneInstance> {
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
    scenes.set(def.id, { def, world, targets, zoneTimers: (def.zones ?? []).map(() => 0) });
  });
  return scenes;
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
  const scenes = makeSceneInstances(catalog, defs);
  const initial = scenes.get(catalog.initialSceneId);
  if (!initial) throw new Error(`createWorldSession: missing initial scene '${catalog.initialSceneId}'`);
  const playerDef = defs.actors.tryGet(WORLD_PLAYER.id);
  if (!playerDef) throw new Error(`world player definition missing '${WORLD_PLAYER.id}'`);
  const player = createActor({ id: 'player', def: playerDef, pos: initial.def.spawn });
  addActor(initial.world, player);
  const runtime = createSceneRuntime(catalog);
  const sim = createSimulation(initial.world, pipe);
  return {
    defs,
    catalog,
    runtime,
    scenes,
    currentSceneId: initial.def.id,
    world: initial.world,
    sim,
    pipe,
    player,
    targets: [...initial.targets],
    attackCooldownMs: 0,
    lastTransition: '',
    flags: { playerDead: false, won: false },
  };
}

function syncSceneClocks(s: WorldSession): void {
  const now = s.world.timeMs;
  for (const scene of s.scenes.values()) scene.world.timeMs = now;
}

function applyTransition(s: WorldSession, transition: SceneTransition): void {
  const previous = currentWorldScene(s);
  removeActor(previous.world, s.player.id);
  // A forced movement owned by the old scene must not follow the player through a
  // portal. Other scene actors and their world state remain untouched.
  clearPulls(previous.world);
  clearKnockbacks(previous.world);

  const next = s.scenes.get(transition.toSceneId);
  if (!next) throw new Error(`applyTransition: missing '${transition.toSceneId}'`);
  s.player.pos = { ...transition.spawn };
  s.player.vel = { x: 0, y: 0 };
  addActor(next.world, s.player);
  syncSceneClocks(s);

  s.world = next.world;
  s.sim = createSimulation(next.world, s.pipe);
  s.currentSceneId = next.def.id;
  s.targets = next.targets;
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
  // Kept in the scene loop for future hazard/minion placements; empty registries are
  // a cheap no-op in the current content.
  tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  s.flags.playerDead = !isAlive(s.player);
}
