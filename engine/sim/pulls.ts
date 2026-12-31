// engine/sim/pulls.ts
// Forced-displacement effects ("hooks", "vortex pulls", "drags"). A pull state says:
// this actor is being dragged toward the source at a fixed speed until it reaches
// `stopDistance` from the source, the timer runs out, or either of them dies.
//
// The movement is resolved with `resolveMove`, so a pull NEVER drags an actor through
// a wall: if the path is blocked the actor simply stops (the pull is dropped). Whether
// a hook may CATCH a target through an obstacle is decided at cast time by the caller
// (see boss.ts: `segmentBlocked` via the beat's `pull.requireLineOfSight`).
//
// Deterministic, DOM-free, no damage logic here — pulls are pure kinematics.

import type { World } from './world.js';
import type { Actor } from './actor.js';
import { isAlive } from './actor.js';
import { moveActor } from './collision.js';
import { dist } from '../core/math.js';
import type { MapRuntime } from './map.js';

/** Live pull bookkeeping (stored in world.pulls). */
export interface PullState {
  /** The actor being dragged. */
  targetId: string;
  /** The actor doing the dragging (the anchor). */
  sourceId: string;
  startedAtMs: number;
  /** Hard stop time (world.timeMs). */
  endsAtMs: number;
  /** Distance between centres at which the target stops. */
  stopDistance: number;
  /** Speed in world units per second (derived at apply time). */
  speed: number;
}

declare module './world.js' {
  interface World {
    /** Active pulls (hooks/drags). Optional: absent = none. */
    pulls?: PullState[];
    /** Active knockbacks (launches). Optional: absent = none. */
    knockbacks?: KnockbackState[];
  }
}

/** Live knockback bookkeeping: a fixed-direction launch for a short duration. */
export interface KnockbackState {
  targetId: string;
  sourceId: string;
  startedAtMs: number;
  endsAtMs: number;
  /** Launch speed (world units/s, derived at apply time). */
  speed: number;
  dirX: number;
  dirY: number;
}

export interface ApplyKnockbackOptions {
  sourceId: string;
  targetId: string;
  /** Launch distance (world units). */
  distance: number;
  /** Launch duration in ms. */
  durationMs: number;
}

/**
 * Launch `targetId` directly away from `sourceId` (spike traps, explosions).
 * Direction is target − source normalized (deterministic +x when coincident).
 * A second launch on the same target REPLACES the previous one. Returns the
 * created state, or null when nothing can be launched.
 */
export function applyKnockback(world: World, opts: ApplyKnockbackOptions): KnockbackState | null {
  if (!(opts.distance > 0) || !(opts.durationMs > 0)) return null;
  const target = world.actors.get(opts.targetId);
  const source = world.actors.get(opts.sourceId);
  if (!target || !source || !isAlive(target) || !isAlive(source)) return null;
  const dx = target.pos.x - source.pos.x;
  const dy = target.pos.y - source.pos.y;
  const d = Math.hypot(dx, dy);
  const ux = d > 1e-9 ? dx / d : 1;
  const uy = d > 1e-9 ? dy / d : 0;
  const state: KnockbackState = {
    targetId: opts.targetId,
    sourceId: opts.sourceId,
    startedAtMs: world.timeMs,
    endsAtMs: world.timeMs + opts.durationMs,
    speed: (opts.distance / opts.durationMs) * 1000,
    dirX: ux,
    dirY: uy,
  };
  const list = (world.knockbacks ?? []).filter((k) => k.targetId !== opts.targetId);
  list.push(state);
  world.knockbacks = list;
  return state;
}

/** True when the actor is currently being launched. */
export function isKnockedBack(world: World, actorId: string): boolean {
  const list = world.knockbacks;
  if (!list || list.length === 0) return false;
  for (const k of list) if (k.targetId === actorId) return true;
  return false;
}

/** Remove knockbacks (all, or only those owned by `sourceId`). */
export function clearKnockbacks(world: World, sourceId?: string): void {
  const list = world.knockbacks;
  if (!list || list.length === 0) return;
  world.knockbacks = sourceId === undefined ? [] : list.filter((k) => k.sourceId !== sourceId);
}

/**
 * Advance all knockbacks by `dtMs` (call once per simulation step, after movement,
 * like pulls). Movement is resolved with `resolveMove` — a launch stops at walls.
 */
export function tickKnockbacks(world: World, dtMs: number, map?: MapRuntime): void {
  const list = world.knockbacks;
  if (!list || list.length === 0) return;
  const keep: KnockbackState[] = [];
  for (const k of list) {
    const target = world.actors.get(k.targetId);
    const source = world.actors.get(k.sourceId);
    if (!target || !source || !isAlive(target) || !isAlive(source) || world.timeMs >= k.endsAtMs) {
      continue;
    }
    if (map?.actors.get(target.id)?.knockback) continue;
    const step = (k.speed * dtMs) / 1000;
    const before = { x: target.pos.x, y: target.pos.y };
    const next = moveActor(world, target, { x: before.x + k.dirX * step, y: before.y + k.dirY * step }, map ? { map } : {});
    target.vel.x = k.dirX * k.speed;
    target.vel.y = k.dirY * k.speed;
    if (dist(before, next) < 1e-4) continue; // blocked by geometry: launch ends
    keep.push(k);
  }
  world.knockbacks = keep;
}

export interface ApplyPullOptions {
  sourceId: string;
  targetId: string;
  /** Stop when the target is this close (centre to centre) to the source. */
  stopDistance: number;
  /** Nominal duration in ms: the initial speed is derived so the pull arrives in time. */
  pullMs: number;
}

/**
 * Start dragging `targetId` toward `sourceId`. Returns the created state, or null when
 * nothing can be pulled (missing actors, dead, already inside stopDistance, bad args).
 * A second pull on the same target REPLACES the previous one.
 */
export function applyPull(world: World, opts: ApplyPullOptions): PullState | null {
  if (!(opts.stopDistance >= 0) || !(opts.pullMs > 0)) return null;
  const target = world.actors.get(opts.targetId);
  const source = world.actors.get(opts.sourceId);
  if (!target || !source || !isAlive(target) || !isAlive(source)) return null;
  const d = dist(target.pos, source.pos);
  if (d <= opts.stopDistance + 1e-9) return null; // already there
  const state: PullState = {
    targetId: opts.targetId,
    sourceId: opts.sourceId,
    startedAtMs: world.timeMs,
    endsAtMs: world.timeMs + opts.pullMs,
    stopDistance: opts.stopDistance,
    speed: Math.max(1, ((d - opts.stopDistance) / opts.pullMs) * 1000),
  };
  const list = (world.pulls ?? []).filter((p) => p.targetId !== opts.targetId);
  list.push(state);
  world.pulls = list;
  return state;
}

/** True when the actor is currently being dragged by any pull. */
export function isPulled(world: World, actorId: string): boolean {
  const list = world.pulls;
  if (!list || list.length === 0) return false;
  for (const p of list) if (p.targetId === actorId) return true;
  return false;
}

/** Remove pulls (all, or only those owned by `sourceId`). */
export function clearPulls(world: World, sourceId?: string): void {
  const list = world.pulls;
  if (!list || list.length === 0) return;
  world.pulls = sourceId === undefined ? [] : list.filter((p) => p.sourceId !== sourceId);
}

/**
 * Advance all pulls by `dtMs` (call once per simulation step, after movement).
 * Order: validate → move toward the anchor (obstacle-aware) → drop finished/blocked.
 */
export function tickPulls(world: World, dtMs: number, map?: MapRuntime): void {
  const list = world.pulls;
  if (!list || list.length === 0) return;
  const keep: PullState[] = [];
  for (const p of list) {
    const target = world.actors.get(p.targetId);
    const source = world.actors.get(p.sourceId);
    if (!target || !source || !isAlive(target) || !isAlive(source) || world.timeMs >= p.endsAtMs) {
      if (target && isAlive(target)) {
        target.vel.x = 0;
        target.vel.y = 0;
      }
      continue;
    }
    const d = dist(target.pos, source.pos);
    if (d <= p.stopDistance + 1e-9) {
      target.vel.x = 0;
      target.vel.y = 0;
      continue; // arrived
    }
    const step = Math.min(d - p.stopDistance, (p.speed * dtMs) / 1000);
    const ux = (source.pos.x - target.pos.x) / (d || 1);
    const uy = (source.pos.y - target.pos.y) / (d || 1);
    const before = { x: target.pos.x, y: target.pos.y };
    // resolveMove keeps the target out of walls/bounds/other actors — no wall clipping.
    const next = moveActor(world, target, { x: before.x + ux * step, y: before.y + uy * step }, map ? { map } : {});
    target.vel.x = ux * p.speed;
    target.vel.y = uy * p.speed;
    const moved = dist(before, next);
    if (moved < 1e-4) {
      // Blocked by geometry: the drag ends here (never push through a wall).
      target.vel.x = 0;
      target.vel.y = 0;
      continue;
    }
    keep.push(p);
  }
  world.pulls = keep;
}
