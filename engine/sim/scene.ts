// engine/sim/scene.ts
// Deterministic runtime for scene transitions and zone membership. The runtime owns
// only map progress; game sessions own actors/worlds and apply zone effects.

import type { SceneCatalog, SceneDef, ScenePortalDef } from '../core/scene.js';
import { pointInSceneArea, validateSceneCatalog } from '../core/scene.js';
import type { Vec2 } from '../core/math.js';

export interface SceneRuntimeState {
  currentSceneId: string;
  /** Zones containing the player in the current scene, in content order. */
  activeZoneIds: string[];
  /**
   * Prevents a portal at the destination spawn from bouncing the player straight
   * back. It arms again only after the player leaves every portal in this scene.
   */
  portalConsumed: boolean;
  transitionCount: number;
}

export interface SceneRuntime {
  catalog: SceneCatalog;
  scenes: Map<string, SceneDef>;
  state: SceneRuntimeState;
}

export interface SceneTransition {
  fromSceneId: string;
  toSceneId: string;
  portalId: string | null;
  spawn: Vec2;
}

export interface SceneTickResult {
  transition: SceneTransition | null;
  activeZoneIds: string[];
  enteredZoneIds: string[];
  exitedZoneIds: string[];
}

export function currentScene(runtime: SceneRuntime): SceneDef {
  const scene = runtime.scenes.get(runtime.state.currentSceneId);
  if (!scene) throw new Error(`currentScene: missing '${runtime.state.currentSceneId}'`);
  return scene;
}

export function createSceneRuntime(catalog: SceneCatalog, initialSceneId = catalog.initialSceneId): SceneRuntime {
  const errors = validateSceneCatalog(catalog);
  if (errors.length) throw new Error(`invalid scene catalog: ${errors.join('; ')}`);
  if (!catalog.scenes.some((s) => s.id === initialSceneId)) throw new Error(`createSceneRuntime: missing '${initialSceneId}'`);
  return {
    catalog,
    scenes: new Map(catalog.scenes.map((scene) => [scene.id, scene])),
    state: {
      currentSceneId: initialSceneId,
      activeZoneIds: [],
      portalConsumed: false,
      transitionCount: 0,
    },
  };
}

/** Explicit scene change for debug tools and the game/session save-load adapters. */
export function enterScene(runtime: SceneRuntime, sceneId: string): SceneTransition {
  const from = currentScene(runtime);
  const target = runtime.scenes.get(sceneId);
  if (!target) throw new Error(`enterScene: missing '${sceneId}'`);
  runtime.state.currentSceneId = sceneId;
  runtime.state.activeZoneIds = [];
  runtime.state.portalConsumed = true;
  runtime.state.transitionCount += 1;
  return { fromSceneId: from.id, toSceneId: target.id, portalId: null, spawn: { ...target.spawn } };
}

function portalAt(scene: SceneDef, pos: Vec2): ScenePortalDef | null {
  for (const portal of scene.portals ?? []) {
    if (pointInSceneArea(pos, portal.area)) return portal;
  }
  return null;
}

/**
 * Update zone membership and, when appropriate, consume a portal. The returned
 * transition is the only signal that a session should swap its active World.
 * Zone enter/exit lists describe the scene being left on a transition.
 */
export function tickScene(runtime: SceneRuntime, pos: Vec2): SceneTickResult {
  const scene = currentScene(runtime);
  const previous = runtime.state.activeZoneIds;
  const active = (scene.zones ?? []).filter((zone) => pointInSceneArea(pos, zone.area)).map((zone) => zone.id);
  const entered = active.filter((id) => !previous.includes(id));
  const exited = previous.filter((id) => !active.includes(id));
  const portal = portalAt(scene, pos);

  if (portal && !runtime.state.portalConsumed) {
    const target = runtime.scenes.get(portal.toSceneId);
    if (!target) throw new Error(`tickScene: missing portal target '${portal.toSceneId}'`);
    runtime.state.currentSceneId = target.id;
    runtime.state.activeZoneIds = [];
    runtime.state.portalConsumed = true;
    runtime.state.transitionCount += 1;
    return {
      transition: {
        fromSceneId: scene.id,
        toSceneId: target.id,
        portalId: portal.id,
        spawn: { ...portal.spawn },
      },
      activeZoneIds: [],
      enteredZoneIds: [],
      exitedZoneIds: exited,
    };
  }

  if (!portal) runtime.state.portalConsumed = false;
  runtime.state.activeZoneIds = active;
  return { transition: null, activeZoneIds: [...active], enteredZoneIds: entered, exitedZoneIds: exited };
}

export interface SerializedSceneRuntime {
  currentSceneId: string;
  activeZoneIds: string[];
  portalConsumed: boolean;
  transitionCount: number;
}

export function serializeSceneRuntime(runtime: SceneRuntime): SerializedSceneRuntime {
  return {
    currentSceneId: runtime.state.currentSceneId,
    activeZoneIds: [...runtime.state.activeZoneIds],
    portalConsumed: runtime.state.portalConsumed,
    transitionCount: runtime.state.transitionCount,
  };
}

export function deserializeSceneRuntime(catalog: SceneCatalog, snapshot: SerializedSceneRuntime): SceneRuntime {
  const runtime = createSceneRuntime(catalog, snapshot.currentSceneId);
  runtime.state.activeZoneIds = [...snapshot.activeZoneIds];
  runtime.state.portalConsumed = snapshot.portalConsumed;
  runtime.state.transitionCount = snapshot.transitionCount;
  return runtime;
}
