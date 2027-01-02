// Deterministic projectile spawning and fixed-step simulation.
// Continuous collision keeps fast shots from tunnelling; a shared spatial hash is
// built once per tick for all active shots. Combat always resolves through the
// existing preview → result → apply pipeline.

import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import type { ProjectileDef, ProjectileInstance } from '../core/projectile.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { CombatResult } from '../core/results.js';
import { damageEvent, statusApplyEvent } from '../core/events.js';
import { clamp, dist, sweptCircleAabb, sweptCircleCircle, type Vec2 } from '../core/math.js';
import { isAlive, isGroundEffectActor, type Actor } from './actor.js';
import { createSpatialHash, segmentBlocked, type SpatialHash } from './collision.js';
import { applyPull } from './pulls.js';
import { allocateSpawnId, type Bounds, type World } from './world.js';
import { resolveStatusReactions } from './status-reactions.js';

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
  targetPool?: readonly string[],
  targetId?: string,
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
    ...(ability.pull ? { pull: { ...ability.pull } } : {}),
    pierce: def.pierce === true,
    collideWithObstacles: def.collideWithObstacles !== false,
    hitIds: [],
    ...(targetPool !== undefined ? { targetPool: [...targetPool] } : {}),
    ...(targetId !== undefined ? { targetId } : {}),
    ...(ability.returningProjectile ? {
      originPos: { ...source.pos },
      returnAtDistance: dist(source.pos, targetPos),
      returnPhase: 'outbound' as const,
      distanceTravelled: 0,
      returnSpeedMult: ability.returningProjectile.speedMult ?? 1,
      returnHitIds: [],
    } : {}),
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
  const grid = createSpatialHash(Math.max(4, maxRadius * 2));
  for (const actor of actors) grid.insert(actor.id, actor.pos);
  return {
    scan: [],
    grid,
    maxRadius,
  };
}

function candidates(
  broadphase: Broadphase,
  world: World,
  from: Vec2,
  to: Vec2,
  radius: number,
  scratch: Actor[],
): Actor[] {
  if (!broadphase.grid) return broadphase.scan;
  const padding = radius + broadphase.maxRadius + 0.01;
  const minX = Math.min(from.x, to.x) - padding;
  const maxX = Math.max(from.x, to.x) + padding;
  const minY = Math.min(from.y, to.y) - padding;
  const maxY = Math.max(from.y, to.y) + padding;
  scratch.length = 0;
  for (const id of broadphase.grid.queryAabb(minX, minY, maxX, maxY)) {
    const actor = world.actors.get(id);
    if (actor) scratch.push(actor);
  }
  return scratch;
}

function pointAt(from: Vec2, to: Vec2, t: number): Vec2 {
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
}

function earlierBoundsExit(best: number | null, t: number): number | null {
  return t >= -EPSILON && (best === null || t < best) ? clamp(t, 0, 1) : best;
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
  // Scalar axes avoid allocating a tuple array for every active projectile.
  for (let axis = 0; axis < 2; axis += 1) {
    const start = axis === 0 ? from.x : from.y;
    const delta = axis === 0 ? to.x - from.x : to.y - from.y;
    const min = axis === 0 ? minX : minY;
    const max = axis === 0 ? maxX : maxY;
    if (start < min - EPSILON || start > max + EPSILON) {
      best = earlierBoundsExit(best, 0);
      continue;
    }
    if (delta > EPSILON && start + delta > max) best = earlierBoundsExit(best, (max - start) / delta);
    if (delta < -EPSILON && start + delta < min) best = earlierBoundsExit(best, (min - start) / delta);
  }
  return best;
}

/** Team ownership is explicit and stable for the whole projectile lifetime. */
function canHit(sourceTeam: ProjectileInstance['sourceTeam'], target: Actor): boolean {
  return target.team !== 'neutral' && target.team !== sourceTeam;
}

function applyProjectilePull(world: World, projectile: ProjectileInstance, target: Actor): void {
  const pull = projectile.pull;
  const source = world.actors.get(projectile.sourceId);
  if (!pull || !source || !isAlive(source) || !isAlive(target)) return;
  if (dist(source.pos, target.pos) > pull.maxRange + EPSILON) return;
  if (pull.requireLineOfSight !== false && segmentBlocked(world.obstacles, source.pos, target.pos, 0)) return;
  applyPull(world, {
    sourceId: source.id,
    targetId: target.id,
    stopDistance: pull.stopDistance,
    pullMs: pull.pullMs,
  });
}

function projectileHasHit(projectile: ProjectileInstance, actorId: string): boolean {
  return projectile.returnPhase === 'return'
    ? (projectile.returnHitIds ?? []).includes(actorId)
    : projectile.hitIds.includes(actorId);
}

function markProjectileHit(projectile: ProjectileInstance, actorId: string): void {
  if (projectile.returnPhase === 'return') {
    projectile.returnHitIds ??= [];
    projectile.returnHitIds.push(actorId);
  } else {
    projectile.hitIds.push(actorId);
  }
}

function resolveHit(
  world: World,
  pipeline: CombatPipeline,
  projectile: ProjectileInstance,
  target: Actor,
  results: CombatResult[],
): void {
  if (projectile.baseAmount > 0) {
    const source = world.actors.get(projectile.sourceId);
    const distanceOrigin = projectile.originPos ?? source?.pos;
    const projectileDistance = distanceOrigin ? dist(distanceOrigin, target.pos) : undefined;
    results.push(pipeline.resolveEvent(world, damageEvent({
      sourceId: projectile.sourceId,
      targetId: target.id,
      damageType: projectile.damageType,
      element: projectile.element,
      amount: projectile.baseAmount,
      abilityId: projectile.abilityId,
      projectileId: projectile.defId,
      ...(projectileDistance !== undefined ? { projectileDistance } : {}),
    })));
  }
  if (!isAlive(target)) return;
  for (const statusId of projectile.appliesStatusIds) {
    results.push(pipeline.resolveEvent(world, statusApplyEvent({
      sourceId: projectile.sourceId,
      targetId: target.id,
      statusId,
      abilityId: projectile.abilityId,
    })));
    if (pipeline.definitions) {
      results.push(...resolveStatusReactions(
        world,
        pipeline.definitions,
        pipeline,
        target.id,
        statusId,
        projectile.sourceId,
        projectile.abilityId,
      ));
    }
  }
  applyProjectilePull(world, projectile, target);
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
  const obstacleList = world.obstacles ?? [];
  const obstacles = obstacleList.some((obstacle) =>
    obstacle.expiresAtMs !== undefined && obstacle.expiresAtMs <= world.timeMs)
    ? obstacleList.filter((obstacle) => obstacle.expiresAtMs === undefined || obstacle.expiresAtMs > world.timeMs)
    : obstacleList;
  const results: CombatResult[] = [];
  const remaining: ProjectileInstance[] = [];
  // These buffers are consumed completely before the next shot, so reuse them
  // instead of allocating two arrays for every projectile on every fixed step.
  const candidateBuffer: Actor[] = [];
  const hitBuffer: ActorHit[] = [];
  const notifyMiss = (projectile: ProjectileInstance): void => {
    if (!projectile.targetId || projectileHasHit(projectile, projectile.targetId)) return;
    const target = world.actors.get(projectile.targetId);
    if (target) pipeline.afterProjectileMiss?.(world, pipeline, projectile, target);
  };

  for (const projectile of active) {
    if (projectile.remainingMs <= EPSILON || projectile.remainingDistance <= EPSILON) {
      notifyMiss(projectile);
      continue;
    }
    let desiredTravel = Math.min(
      (projectile.speed * dtMs) / 1000,
      projectile.remainingDistance,
      (projectile.speed * projectile.remainingMs) / 1000,
    );
    const startPos = { ...projectile.pos };
    let turnAfterStep = false;
    if (projectile.returnPhase === 'outbound' && projectile.returnAtDistance !== undefined) {
      const outboundRemaining = Math.max(0, projectile.returnAtDistance - (projectile.distanceTravelled ?? 0));
      if (desiredTravel >= outboundRemaining - EPSILON) {
        desiredTravel = outboundRemaining;
        turnAfterStep = true;
      }
    }
    if (desiredTravel <= EPSILON && !turnAfterStep) {
      notifyMiss(projectile);
      continue;
    }
    const desiredEnd = {
      x: projectile.pos.x + projectile.dir.x * desiredTravel,
      y: projectile.pos.y + projectile.dir.y * desiredTravel,
    };
    const boundsT = boundsExitT(projectile.pos, desiredEnd, projectile.radius, world.bounds);
    const end = boundsT === null ? desiredEnd : pointAt(projectile.pos, desiredEnd, boundsT);
    if (boundsT === 0) {
      notifyMiss(projectile);
      continue;
    }

    let obstacleT: number | null = null;
    if (projectile.collideWithObstacles) {
      for (const obstacle of obstacles) {
        const t = sweptCircleAabb(projectile.pos, end, projectile.radius, obstacle);
        if (t !== null && (obstacleT === null || t < obstacleT)) obstacleT = t;
      }
    }

    const hits = hitBuffer;
    hits.length = 0;
    for (const actor of candidates(broadphase, world, projectile.pos, end, projectile.radius, candidateBuffer)) {
      if (actor.id === projectile.sourceId || projectileHasHit(projectile, actor.id)) continue;
      if (projectile.targetPool !== undefined && !projectile.targetPool.includes(actor.id)) continue;
      if (!isAlive(actor) || !canHit(projectile.sourceTeam, actor)) continue;
      const t = sweptCircleCircle(projectile.pos, end, projectile.radius, actor.pos, actor.radius);
      if (t !== null) hits.push({ actor, t });
    }
    hits.sort((a, b) => a.t - b.t || a.actor.id.localeCompare(b.actor.id));

    const first = hits[0];
    const obstacleFirst = obstacleT !== null && (first === undefined || obstacleT <= first.t + EPSILON);
    let keep = true;

    if (!projectile.pierce && first && !obstacleFirst) {
      markProjectileHit(projectile, first.actor.id);
      const blocked = pipeline.beforeProjectileHit?.(world, pipeline, projectile, first.actor) === true;
      if (!blocked) resolveHit(world, pipeline, projectile, first.actor, results);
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
          markProjectileHit(projectile, hit.actor.id);
          const blocked = pipeline.beforeProjectileHit?.(world, pipeline, projectile, hit.actor) === true;
          if (blocked) {
            keep = false;
            break;
          }
          resolveHit(world, pipeline, projectile, hit.actor, results);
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

    if (turnAfterStep && keep && obstacleT === null && boundsT === null) {
      // Turn only at the captured outbound distance. The return uses a separate
      // hit set, so each eligible actor can be hit once on each leg.
      projectile.pos = desiredEnd;
      projectile.distanceTravelled = projectile.returnAtDistance!;
      projectile.returnPhase = 'return';
      projectile.dir = { x: -projectile.dir.x, y: -projectile.dir.y };
      projectile.speed *= projectile.returnSpeedMult ?? 1;
      projectile.remainingDistance = projectile.returnAtDistance!;
    } else if (keep) {
      projectile.distanceTravelled = (projectile.distanceTravelled ?? 0) + dist(startPos, projectile.pos);
    }
    if (projectile.remainingMs <= EPSILON || projectile.remainingDistance <= EPSILON) keep = false;
    if (!keep) notifyMiss(projectile);
    if (keep) remaining.push(projectile);
  }

  if (remaining.length === 0) delete world.projectiles;
  else world.projectiles = remaining;
  return results;
}
