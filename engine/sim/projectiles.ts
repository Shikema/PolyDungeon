// Deterministic projectile spawning and fixed-step simulation.
// Continuous collision keeps fast shots from tunnelling; a shared spatial hash is
// built once per tick for all active shots. Combat always resolves through the
// existing preview → result → apply pipeline.

import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import type { ProjectileDef, ProjectileInstance } from '../core/projectile.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { CombatResult } from '../core/results.js';
import { damageEvent, statusApplyEvent } from '../core/events.js';
import { clamp, sweptCircleAabb, sweptCircleCircle, type Vec2 } from '../core/math.js';
import { isAlive, isGroundEffectActor, type Actor } from './actor.js';
import { buildGrid, type SpatialHash } from './collision.js';
import { allocateSpawnId, type Bounds, type World } from './world.js';

const ACTOR_SCAN_THRESHOLD = 64;
const EPSILON = 1e-9;

export function projectileDefinitionForAbility(
  defs: DefinitionSet,
  ability: AbilityDef,
): ProjectileDef | undefined {
  if (ability.attackType !== 'projectile' || !ability.projectileId) return undefined;
  return defs.projectiles.tryGet(ability.projectileId);
}

/** Spawn a non-homing shot with all mutable/combat values captured at activation. */
export function spawnProjectile(
  world: World,
  def: ProjectileDef,
  ability: AbilityDef,
  source: Actor,
  targetPos: Vec2,
): ProjectileInstance {
  const dx = targetPos.x - source.pos.x;
  const dy = targetPos.y - source.pos.y;
  const length = Math.hypot(dx, dy);
  const facingLength = Math.hypot(source.facing.x, source.facing.y);
  const dir = length > EPSILON
    ? { x: dx / length, y: dy / length }
    : facingLength > EPSILON
      ? { x: source.facing.x / facingLength, y: source.facing.y / facingLength }
      : { x: 1, y: 0 };
  const instance: ProjectileInstance = {
    id: allocateSpawnId(world, 'projectile'),
    defId: def.id,
    abilityId: ability.id,
    sourceId: source.id,
    sourceTeam: source.team,
    pos: { ...source.pos },
    dir,
    speed: def.speed,
    radius: def.radius,
    remainingMs: def.lifetimeMs,
    remainingDistance: Math.min(def.range, (def.speed * def.lifetimeMs) / 1000),
    damageType: ability.damageType,
    ...(ability.element !== undefined ? { element: ability.element } : {}),
    baseAmount: ability.baseAmount,
    appliesStatusIds: [...(ability.appliesStatusIds ?? [])],
    pierce: def.pierce === true,
    collideWithObstacles: def.collideWithObstacles !== false,
    hitIds: [],
  };
  if (!world.projectiles) world.projectiles = [];
  world.projectiles.push(instance);
  return instance;
}

/** Clear all shots, or only shots owned by one source (scene leash/transition cleanup). */
export function clearProjectiles(world: World, sourceId?: string): void {
  if (!world.projectiles) return;
  if (sourceId === undefined) {
    delete world.projectiles;
    return;
  }
  const remaining = world.projectiles.filter((projectile) => projectile.sourceId !== sourceId);
  if (remaining.length === 0) delete world.projectiles;
  else world.projectiles = remaining;
}

interface Broadphase {
  scan: Actor[];
  grid?: SpatialHash;
  maxRadius: number;
}

function makeBroadphase(world: World): Broadphase {
  const actors: Actor[] = [];
  let maxRadius = 0;
  for (const actor of world.actors.values()) {
    if (!actor.alive || isGroundEffectActor(actor)) continue;
    actors.push(actor);
    maxRadius = Math.max(maxRadius, actor.radius);
  }
  if (actors.length < ACTOR_SCAN_THRESHOLD) return { scan: actors, maxRadius };
  return {
    scan: [],
    grid: buildGrid(world, Math.max(4, maxRadius * 2)),
    maxRadius,
  };
}

function candidates(
  broadphase: Broadphase,
  world: World,
  from: Vec2,
  to: Vec2,
  radius: number,
): Actor[] {
  if (!broadphase.grid) return broadphase.scan;
  const padding = radius + broadphase.maxRadius + 0.01;
  const minX = Math.min(from.x, to.x) - padding;
  const maxX = Math.max(from.x, to.x) + padding;
  const minY = Math.min(from.y, to.y) - padding;
  const maxY = Math.max(from.y, to.y) + padding;
  const result: Actor[] = [];
  for (const id of broadphase.grid.queryAabb(minX, minY, maxX, maxY)) {
    const actor = world.actors.get(id);
    if (actor) result.push(actor);
  }
  return result;
}

function pointAt(from: Vec2, to: Vec2, t: number): Vec2 {
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
}

/** Return the first exit from the radius-inset arena rectangle, if the segment exits. */
function boundsExitT(from: Vec2, to: Vec2, radius: number, bounds: Bounds): number | null {
  let minX = bounds.minX + radius;
  let maxX = bounds.maxX - radius;
  let minY = bounds.minY + radius;
  let maxY = bounds.maxY - radius;
  if (minX > maxX) minX = maxX = (bounds.minX + bounds.maxX) / 2;
  if (minY > maxY) minY = maxY = (bounds.minY + bounds.maxY) / 2;
  let best: number | null = null;
  const consider = (t: number): void => {
    if (t >= -EPSILON && (best === null || t < best)) best = clamp(t, 0, 1);
  };
  for (const [start, delta, min, max] of [
    [from.x, to.x - from.x, minX, maxX],
    [from.y, to.y - from.y, minY, maxY],
  ] as Array<[number, number, number, number]>) {
    if (start < min - EPSILON || start > max + EPSILON) {
      consider(0);
      continue;
    }
    if (delta > EPSILON && start + delta > max) consider((max - start) / delta);
    if (delta < -EPSILON && start + delta < min) consider((min - start) / delta);
  }
  return best;
}

/** Team ownership is explicit and stable for the whole projectile lifetime. */
function canHit(sourceTeam: ProjectileInstance['sourceTeam'], target: Actor): boolean {
  return target.team !== 'neutral' && target.team !== sourceTeam;
}

function resolveHit(
  world: World,
  pipeline: CombatPipeline,
  projectile: ProjectileInstance,
  target: Actor,
): CombatResult[] {
  const results: CombatResult[] = [];
  if (projectile.baseAmount > 0) {
    results.push(pipeline.resolveEvent(world, damageEvent({
      sourceId: projectile.sourceId,
      targetId: target.id,
      damageType: projectile.damageType,
      element: projectile.element,
      amount: projectile.baseAmount,
      abilityId: projectile.abilityId,
    })));
  }
  if (!isAlive(target)) return results;
  for (const statusId of projectile.appliesStatusIds) {
    results.push(pipeline.resolveEvent(world, statusApplyEvent({
      sourceId: projectile.sourceId,
      targetId: target.id,
      statusId,
      abilityId: projectile.abilityId,
    })));
  }
  return results;
}

interface ActorHit {
  actor: Actor;
  t: number;
}

/**
 * Advance all existing shots by one fixed step. New shots created by due casts or
 * queued actions are intentionally ticked on the following step, avoiding a
 * full-step displacement before their activation timestamp.
 */
export function tickProjectiles(world: World, pipeline: CombatPipeline, dtMs: number): CombatResult[] {
  const active = world.projectiles;
  if (!active || active.length === 0 || !(dtMs > 0)) return [];
  const broadphase = makeBroadphase(world);
  const obstacles = (world.obstacles ?? []).filter((obstacle) =>
    obstacle.expiresAtMs === undefined || obstacle.expiresAtMs > world.timeMs);
  const results: CombatResult[] = [];
  const remaining: ProjectileInstance[] = [];

  for (const projectile of active) {
    if (projectile.remainingMs <= EPSILON || projectile.remainingDistance <= EPSILON) continue;
    const desiredTravel = Math.min(
      (projectile.speed * dtMs) / 1000,
      projectile.remainingDistance,
      (projectile.speed * projectile.remainingMs) / 1000,
    );
    if (desiredTravel <= EPSILON) continue;
    const desiredEnd = {
      x: projectile.pos.x + projectile.dir.x * desiredTravel,
      y: projectile.pos.y + projectile.dir.y * desiredTravel,
    };
    const boundsT = boundsExitT(projectile.pos, desiredEnd, projectile.radius, world.bounds);
    const end = boundsT === null ? desiredEnd : pointAt(projectile.pos, desiredEnd, boundsT);
    if (boundsT === 0) continue;

    let obstacleT: number | null = null;
    if (projectile.collideWithObstacles) {
      for (const obstacle of obstacles) {
        const t = sweptCircleAabb(projectile.pos, end, projectile.radius, obstacle);
        if (t !== null && (obstacleT === null || t < obstacleT)) obstacleT = t;
      }
    }

    const hits: ActorHit[] = [];
    for (const actor of candidates(broadphase, world, projectile.pos, end, projectile.radius)) {
      if (actor.id === projectile.sourceId || projectile.hitIds.includes(actor.id)) continue;
      if (!isAlive(actor) || !canHit(projectile.sourceTeam, actor)) continue;
      const t = sweptCircleCircle(projectile.pos, end, projectile.radius, actor.pos, actor.radius);
      if (t !== null) hits.push({ actor, t });
    }
    hits.sort((a, b) => a.t - b.t || a.actor.id.localeCompare(b.actor.id));

    const first = hits[0];
    const obstacleFirst = obstacleT !== null && (first === undefined || obstacleT <= first.t + EPSILON);
    let keep = true;

    if (!projectile.pierce && first && !obstacleFirst) {
      projectile.hitIds.push(first.actor.id);
      results.push(...resolveHit(world, pipeline, projectile, first.actor));
      projectile.pos = pointAt(projectile.pos, end, first.t);
      keep = false;
    } else if (obstacleFirst) {
      projectile.pos = pointAt(projectile.pos, end, obstacleT!);
      keep = false;
    } else {
      // Consume range/lifetime even when an obstacle or arena boundary ends the
      // segment early. Otherwise a short shot can keep flying next tick.
      const elapsedMs = Math.min(
        dtMs,
        projectile.remainingMs,
        (desiredTravel / projectile.speed) * 1000,
      );
      projectile.remainingMs = Math.max(0, projectile.remainingMs - elapsedMs);
      projectile.remainingDistance = Math.max(
        0,
        projectile.remainingDistance - desiredTravel * (boundsT ?? obstacleT ?? 1),
      );
      if (projectile.pierce) {
        for (const hit of hits) {
          if (obstacleT !== null && hit.t >= obstacleT - EPSILON) break;
          if (!isAlive(hit.actor)) continue;
          projectile.hitIds.push(hit.actor.id);
          results.push(...resolveHit(world, pipeline, projectile, hit.actor));
        }
      }
      if (obstacleT !== null) {
        projectile.pos = pointAt(projectile.pos, end, obstacleT);
        keep = false;
      } else if (boundsT !== null) {
        projectile.pos = end;
        keep = false;
      } else {
        projectile.pos = end;
      }
    }

    if (projectile.remainingMs <= EPSILON || projectile.remainingDistance <= EPSILON) keep = false;
    if (keep) remaining.push(projectile);
  }

  if (remaining.length === 0) delete world.projectiles;
  else world.projectiles = remaining;
  return results;
}
