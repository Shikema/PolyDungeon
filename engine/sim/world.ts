// engine/sim/world.ts
// World: the container for live gameplay state. Serializable (for replay/tests) and
// DOM-free. Definitions are NOT stored here — only state that changes during play.

import type { Actor, ActorComponents } from './actor.js';
import { normalizeHeroAbilityComponent } from '../core/hero_abilities.js';
import type { ProjectileInstance } from '../core/projectile.js';
import type { RNG } from '../core/rng.js';
import { createRNG } from '../core/rng.js';

/** Rectangular arena bounds (world-space, Y grows downward like screen space). */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Default arena extent — a world-construction config, NOT balance. */
export const DEFAULT_WORLD_BOUNDS: Bounds = { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 };

/** A blocking axis-aligned rectangle (walls, pillars). Blocks movement only. */
export interface Obstacle {
  id: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Temporary obstacle expiry (world.timeMs); absent = permanent. */
  expiresAtMs?: number;
  /** Optional owner for scoped temporary geometry (for example, one boss fight). */
  ownerId?: string;
}

declare module './world.js' {
  interface World {
    /** Active scene-local projectiles; absent means no projectile registry is needed. */
    projectiles?: ProjectileInstance[];
    /** Optional release-room enemy budget, including later summons. */
    enemySpawnLimit?: number;
    enemySpawned?: number;
  }
}

export interface World {
  tick: number;
  /** Elapsed simulation time in ms (fixed-step accumulated). */
  timeMs: number;
  actors: Map<string, Actor>;
  rng: RNG;
  seed: number;
  /** Monotonic id source for spawned actors (deterministic). */
  nextSpawnIndex: number;
  /** Arena bounds; actors are clamped inside (minus their radius). */
  bounds: Bounds;
  /** Static blocking rectangles (walls). Optional: absent = open floor. */
  obstacles?: Obstacle[];
  /** Slippery floor (arena modifier): player movement gains inertia in the sim. */
  slippery?: boolean;
}

export interface CreateWorldOptions {
  seed: number;
  bounds?: Bounds;
  obstacles?: Obstacle[];
}

export function createWorld(opts: CreateWorldOptions): World {
  return {
    tick: 0,
    timeMs: 0,
    actors: new Map(),
    rng: createRNG(opts.seed),
    seed: opts.seed,
    nextSpawnIndex: 0,
    bounds: opts.bounds ? { ...opts.bounds } : { ...DEFAULT_WORLD_BOUNDS },
    obstacles: opts.obstacles ? opts.obstacles.map((o) => ({ ...o })) : [],
  };
}

export function addActor(world: World, actor: Actor): void {
  if (world.actors.has(actor.id)) {
    throw new Error(`addActor: duplicate actor id '${actor.id}'`);
  }
  world.actors.set(actor.id, actor);
  // Membership is part of the collision broadphase key, not just its positions.
  (world as World & { actorGrid?: unknown }).actorGrid = undefined;
}

export function getActor(world: World, id: string): Actor {
  const a = world.actors.get(id);
  if (!a) throw new Error(`getActor: missing '${id}'`);
  return a;
}

export function removeActor(world: World, id: string): void {
  world.actors.delete(id);
  (world as World & { actorGrid?: unknown }).actorGrid = undefined;
}

export function actorCount(world: World): number {
  return world.actors.size;
}

/** Allocate a deterministic id for a spawned actor (minions/deployables/hazards). */
export function allocateSpawnId(world: World, prefix: string): string {
  const n = world.nextSpawnIndex++;
  return `${prefix}_${n}`;
}

// ---------------------------------------------------------------------------
// Serialization (for deterministic replay and snapshot tests).
// RNG state is captured explicitly so restore is exact.
// ---------------------------------------------------------------------------

export interface SerializedActor extends Omit<Actor, 'components'> {
  components: ActorComponents;
}

/** Actor state is plain data; JSON cloning also detaches nested status components. */
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function serializeActor(actor: Actor): SerializedActor {
  return cloneJson(actor);
}

export function deserializeActor(snapshot: SerializedActor): Actor {
  const actor = cloneJson(snapshot);
  if (actor.components.heroAbilities) normalizeHeroAbilityComponent(actor.components.heroAbilities);
  return actor;
}

export interface SerializedWorld {
  tick: number;
  timeMs: number;
  seed: number;
  rngState: number;
  nextSpawnIndex: number;
  bounds: Bounds;
  obstacles?: Obstacle[];
  actors: SerializedActor[];
  /** Optional for backwards-compatible snapshots from before projectile support. */
  projectiles?: ProjectileInstance[];
  /** Optional release-room spawn budget; absent means unlimited/legacy behavior. */
  enemySpawnLimit?: number;
  enemySpawned?: number;
}

export function serializeWorld(world: World): SerializedWorld {
  const actors: SerializedActor[] = [];
  for (const a of world.actors.values()) actors.push(serializeActor(a));
  const saved: SerializedWorld = {
    tick: world.tick,
    timeMs: world.timeMs,
    seed: world.seed,
    rngState: world.rng.getState(),
    nextSpawnIndex: world.nextSpawnIndex,
    bounds: { ...world.bounds },
    obstacles: world.obstacles ? world.obstacles.map((o) => ({ ...o })) : [],
    actors,
  };
  if (world.projectiles !== undefined) saved.projectiles = cloneJson(world.projectiles);
  if (world.enemySpawnLimit !== undefined) saved.enemySpawnLimit = world.enemySpawnLimit;
  if (world.enemySpawned !== undefined) saved.enemySpawned = world.enemySpawned;
  return saved;
}

export function deserializeWorld(sw: SerializedWorld): World {
  const world: World = {
    tick: sw.tick,
    timeMs: sw.timeMs,
    seed: sw.seed,
    actors: new Map(),
    rng: createRNG(sw.seed),
    nextSpawnIndex: sw.nextSpawnIndex,
    bounds: sw.bounds ? { ...sw.bounds } : { ...DEFAULT_WORLD_BOUNDS },
    obstacles: sw.obstacles ? sw.obstacles.map((o) => ({ ...o })) : [],
  };
  world.rng.setState(sw.rngState);
  if (sw.projectiles !== undefined) world.projectiles = cloneJson(sw.projectiles);
  if (sw.enemySpawnLimit !== undefined) world.enemySpawnLimit = sw.enemySpawnLimit;
  if (sw.enemySpawned !== undefined) world.enemySpawned = sw.enemySpawned;
  for (const a of sw.actors) {
    const actor = deserializeActor(a);
    addActor(world, actor);
  }
  return world;
}
