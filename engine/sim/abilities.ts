// engine/sim/abilities.ts
// Data-driven ability activation and lifecycle. This module owns gameplay state only;
// it does not know about DOM, meshes, skeletons or renderer animation assets.
//
// AbilityDef remains data. An actor owns an optional `abilities` component containing
// absolute-time cooldowns and at most one active cast. Consequently cooldown/cast
// state is included by the existing world/actor JSON serialization automatically.
//
// Effects deliberately use the existing combat events. In particular, execution is
// NOT emulated as ordinary damage: generic activation rejects `isExecution` abilities
// because ExecuteEvent requires its explicit boss/pattern/phase/danger-zone context.

import type { Actor, AbilityCastState, AbilityComponent } from './actor.js';
import { isAlive } from './actor.js';
import { faceActor, facePosition } from './facing.js';
import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { CombatResult } from '../core/results.js';
import type { ProjectileInstance } from '../core/projectile.js';
import { isOwnedSkillAbility, resolveSkillAbilityDef } from '../core/skillset.js';
import { damageEvent, statusApplyEvent } from '../core/events.js';
import { projectileDefinitionForAbility, spawnProjectile } from './projectiles.js';
import { clamp, dist, type Vec2 } from '../core/math.js';
import { isStunned } from '../core/status.js';
import { segmentBlocked } from './collision.js';
import { applyPull } from './pulls.js';
import type { AbilityAction, AbilityActionInput } from './input.js';
import type { Simulation } from './simulation.js';
import type { World } from './world.js';
import { heroAbilityDefinitionForActor, recordHeroAbilityFeedback } from './hero_abilities.js';
import { heroAbilityAccess } from '../core/hero_abilities.js';

export interface AbilityActivationResult {
  actorId: string;
  abilityId: string;
  accepted: boolean;
  reason?: string;
  /** Present for a timed cast; immediate casts have no persistent cast state. */
  cast?: AbilityCastState;
  /** Combat results produced by an immediate cast (empty for a timed cast start). */
  results: CombatResult[];
  /** A projectile spawned by an immediate projectile ability, if any. */
  projectile?: ProjectileInstance;
}

export interface AbilityResolution {
  actorId: string;
  abilityId: string;
  results: CombatResult[];
  projectile?: ProjectileInstance;
}

export interface AbilityCastView {
  abilityId: string;
  animationId?: string;
  /** 0 at cast start, 1 at completion. */
  progress: number;
  remainingMs: number;
}

function cloneCast(cast: AbilityCastState): AbilityCastState {
  return {
    abilityId: cast.abilityId,
    startedAtMs: cast.startedAtMs,
    completesAtMs: cast.completesAtMs,
    ...(cast.animationId !== undefined ? { animationId: cast.animationId } : {}),
    ...(cast.targetId !== undefined ? { targetId: cast.targetId } : {}),
    ...(cast.targetPos !== undefined ? { targetPos: { ...cast.targetPos } } : {}),
  };
}

function normalizeAction(input: AbilityActionInput): AbilityAction {
  if (typeof input === 'string') return { abilityId: input };
  return {
    abilityId: input.abilityId,
    ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
    ...(input.targetPos !== undefined ? { targetPos: { ...input.targetPos } } : {}),
  };
}

function abilityComponent(actor: Actor, create = false): AbilityComponent | undefined {
  if (!actor.components.abilities && create) actor.components.abilities = { cooldowns: {} };
  return actor.components.abilities;
}

/** Absolute timestamp at which an ability becomes ready, if one has been recorded. */
export function abilityCooldownReadyAt(actor: Actor, abilityId: string): number | undefined {
  return actor.components.abilities?.cooldowns?.[abilityId];
}

/** Remaining cooldown in ms; zero means ready. */
export function abilityCooldownRemaining(actor: Actor, abilityId: string, nowMs: number): number {
  const readyAt = abilityCooldownReadyAt(actor, abilityId);
  return readyAt === undefined ? 0 : Math.max(0, readyAt - nowMs);
}

/** Set an absolute ready-at timestamp. Primarily for save migration and explicit refunds. */
export function setAbilityCooldown(actor: Actor, abilityId: string, readyAtMs: number): void {
  if (!Number.isFinite(readyAtMs)) throw new Error(`setAbilityCooldown: invalid readyAtMs for '${abilityId}'`);
  const component = abilityComponent(actor, true)!;
  if (!component.cooldowns) component.cooldowns = {};
  component.cooldowns[abilityId] = readyAtMs;
}

/** Remove a cooldown record without touching any active cast. */
export function clearAbilityCooldown(actor: Actor, abilityId: string): boolean {
  const component = abilityComponent(actor);
  if (!component?.cooldowns || component.cooldowns[abilityId] === undefined) return false;
  delete component.cooldowns[abilityId];
  return true;
}

/** True while an actor has a live, timed cast. */
export function isAbilityCasting(actor: Actor): boolean {
  return isAlive(actor) && actor.components.abilities?.cast !== undefined;
}

/** Cancel an in-progress cast without changing its already-started cooldown. */
export function cancelAbilityCast(actor: Actor): boolean {
  const component = abilityComponent(actor);
  if (!component?.cast) return false;
  delete component.cast;
  return true;
}

/** View-friendly cast state; no renderer object or animation is created here. */
export function abilityCastView(actor: Actor, nowMs: number): AbilityCastView | undefined {
  const cast = actor.components.abilities?.cast;
  if (!cast || !isAlive(actor)) return undefined;
  const duration = Math.max(0, cast.completesAtMs - cast.startedAtMs);
  const progress = duration === 0 ? 1 : clamp((nowMs - cast.startedAtMs) / duration, 0, 1);
  return {
    abilityId: cast.abilityId,
    animationId: cast.animationId,
    progress,
    remainingMs: Math.max(0, cast.completesAtMs - nowMs),
  };
}

function opposing(caster: Actor, target: Actor): boolean {
  return target.team !== 'neutral' && target.team !== caster.team;
}

function eligible(caster: Actor, target: Actor, mode: NonNullable<AbilityDef['targeting']>): boolean {
  if (target.id === caster.id) return mode === 'self';
  if (mode === 'self' || mode === 'point') return mode === 'point' && opposing(caster, target);
  if (mode === 'nearestEnemy') return opposing(caster, target);
  return true;
}

function finitePoint(point: Vec2 | undefined): point is Vec2 {
  return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function inRange(world: World, caster: Actor, def: AbilityDef, to: Vec2, targetRadius = 0): boolean {
  if (def.range === undefined) return true;
  return dist(caster.pos, to) <= def.range + targetRadius;
}

function hasLineOfSight(world: World, def: AbilityDef, from: Vec2, to: Vec2): boolean {
  return def.requireLineOfSight !== true || !segmentBlocked(world.obstacles, from, to, 0);
}

type PrimarySelection =
  | { ok: true; target: Actor | null; pos: Vec2 }
  | { ok: false; reason: string };

/**
 * Resolve a primary target without mutating anything. Explicit targetId is supported
 * for targeted abilities; nearest modes are deterministic (distance, then actor id).
 */
function selectPrimary(
  world: World,
  caster: Actor,
  def: AbilityDef,
  request: AbilityAction,
): PrimarySelection {
  const mode = def.targeting ?? 'nearestEnemy';
  if (mode === 'self') {
    if (request.targetId !== undefined && request.targetId !== caster.id) {
      return { ok: false, reason: 'self ability cannot target another actor' };
    }
    return { ok: true, target: caster, pos: { ...caster.pos } };
  }

  if (mode === 'point') {
    if (!finitePoint(request.targetPos)) return { ok: false, reason: 'point ability requires targetPos' };
    if (!inRange(world, caster, def, request.targetPos)) return { ok: false, reason: 'target point is out of range' };
    if (!hasLineOfSight(world, def, caster.pos, request.targetPos)) {
      return { ok: false, reason: 'line of sight is blocked' };
    }
    return { ok: true, target: null, pos: { ...request.targetPos } };
  }

  if (request.targetId !== undefined) {
    const target = world.actors.get(request.targetId);
    if (!target || !isAlive(target)) return { ok: false, reason: `target '${request.targetId}' is not alive` };
    if (target.id === caster.id) return { ok: false, reason: 'ability requires another actor as target' };
    if (!eligible(caster, target, mode)) return { ok: false, reason: 'target is not a valid enemy' };
    if (!inRange(world, caster, def, target.pos, target.radius)) return { ok: false, reason: 'target is out of range' };
    if (!hasLineOfSight(world, def, caster.pos, target.pos)) return { ok: false, reason: 'line of sight is blocked' };
    return { ok: true, target, pos: { ...target.pos } };
  }

  let best: Actor | null = null;
  let bestDistance = Infinity;
  for (const candidate of world.actors.values()) {
    if (!isAlive(candidate) || !eligible(caster, candidate, mode)) continue;
    const distance = dist(caster.pos, candidate.pos);
    if (!inRange(world, caster, def, candidate.pos, candidate.radius)) continue;
    if (!hasLineOfSight(world, def, caster.pos, candidate.pos)) continue;
    if (
      distance < bestDistance - 1e-9 ||
      (Math.abs(distance - bestDistance) <= 1e-9 && best !== null && candidate.id < best.id)
    ) {
      best = candidate;
      bestDistance = distance;
    }
  }
  if (!best) return { ok: false, reason: 'no valid target in range' };
  return { ok: true, target: best, pos: { ...best.pos } };
}

export interface AutomaticAbilityTarget {
  target: Actor | null;
  pos: Vec2;
}

/**
 * Read-only target resolution shared by automatic schedulers and the normal cast
 * path. It uses selectPrimary itself, so distance, team and tie-breaking rules cannot
 * drift between the planner and requestAbility.
 */
export function automaticAbilityTarget(
  world: World,
  caster: Actor,
  def: AbilityDef,
  targetPos?: Vec2,
): AutomaticAbilityTarget | undefined {
  const selected = selectPrimary(world, caster, def, {
    abilityId: def.id,
    ...(targetPos ? { targetPos: { ...targetPos } } : {}),
  });
  if (!selected.ok) return undefined;
  return { target: selected.target, pos: { ...selected.pos } };
}

/** Keep a timed cast's facing on its current target or ground point. */
function faceCastTarget(world: World, caster: Actor, def: AbilityDef, cast: AbilityCastState): void {
  const target = cast.targetId ? world.actors.get(cast.targetId) : undefined;
  if (target && isAlive(target)) {
    faceActor(caster, target);
  } else if (def.targeting === 'point' && cast.targetPos) {
    facePosition(caster, cast.targetPos);
  }
}

/** Recheck a targeted cast at completion; a moved/dead target can make it fizzle. */
function castTargetsStillValid(world: World, caster: Actor, def: AbilityDef, cast: AbilityCastState): boolean {
  if (def.attackType === 'projectile' && cast.targetId) {
    const target = world.actors.get(cast.targetId);
    if (!target || !isAlive(target)) return false;
  }
  if (def.range === undefined && def.requireLineOfSight !== true) return true;
  const center = cast.targetId ? world.actors.get(cast.targetId)?.pos : cast.targetPos;
  if (!center) return false;
  const target = cast.targetId ? world.actors.get(cast.targetId) : undefined;
  if (!inRange(world, caster, def, center, target?.radius ?? 0)) return false;
  return hasLineOfSight(world, def, caster.pos, center);
}

function effectTargets(
  world: World,
  caster: Actor,
  def: AbilityDef,
  cast: AbilityCastState,
): Actor[] {
  if (!castTargetsStillValid(world, caster, def, cast)) return [];
  const mode = def.targeting ?? 'nearestEnemy';
  if (mode === 'self') return isAlive(caster) ? [caster] : [];

  const primary = cast.targetId ? world.actors.get(cast.targetId) : undefined;
  if (cast.targetId && (!primary || !isAlive(primary))) return [];
  const center = def.areaOrigin === 'caster'
    ? { ...caster.pos }
    : primary?.pos ?? cast.targetPos;
  if (!center) return [];

  const radius = def.areaRadius ?? 0;
  if (radius <= 0) {
    if (primary && isAlive(primary)) return [primary];
    // A valid point definition always has an area radius. This fallback is only for
    // malformed old snapshots: choose the closest opposing actor at the point.
    let best: Actor | null = null;
    let bestDistance = Infinity;
    for (const candidate of world.actors.values()) {
      if (!isAlive(candidate) || !eligible(caster, candidate, mode)) continue;
      const d = dist(center, candidate.pos);
      if (d < bestDistance) {
        best = candidate;
        bestDistance = d;
      }
    }
    return best ? [best] : [];
  }

  const targets: Actor[] = [];
  for (const candidate of world.actors.values()) {
    if (!isAlive(candidate) || !eligible(caster, candidate, mode)) continue;
    if (dist(center, candidate.pos) <= radius + candidate.radius) targets.push(candidate);
  }
  return targets;
}

interface CastResolution {
  results: CombatResult[];
  projectile?: ProjectileInstance;
}

/** Apply an ability's optional pull through the existing collision-safe pull runtime. */
function applyAbilityPull(
  world: World,
  caster: Actor,
  target: Actor,
  pull: NonNullable<AbilityDef['pull']>,
): void {
  if (!opposing(caster, target) || !isAlive(target)) return;
  if (dist(caster.pos, target.pos) > pull.maxRange + 1e-9) return;
  if (pull.requireLineOfSight !== false && segmentBlocked(world.obstacles, caster.pos, target.pos, 0)) return;
  applyPull(world, {
    sourceId: caster.id,
    targetId: target.id,
    stopDistance: pull.stopDistance,
    pullMs: pull.pullMs,
  });
}

function resolveCast(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  caster: Actor,
  def: AbilityDef,
  cast: AbilityCastState,
): CastResolution {
  if (!castTargetsStillValid(world, caster, def, cast)) return { results: [] };
  if (def.attackType === 'projectile') {
    const projectileDef = projectileDefinitionForAbility(defs, def);
    if (!projectileDef || !cast.targetPos) return { results: [] };
    const targetPos = cast.targetId ? world.actors.get(cast.targetId)?.pos ?? cast.targetPos : cast.targetPos;
    const projectile = spawnProjectile(world, projectileDef, def, caster, targetPos);
    return { results: [], projectile };
  }

  const results: CombatResult[] = [];
  for (const target of effectTargets(world, caster, def, cast)) {
    if (!isAlive(target)) continue;
    if (def.baseAmount > 0) {
      results.push(
        pipeline.resolveEvent(
          world,
          damageEvent({
            sourceId: caster.id,
            targetId: target.id,
            damageType: def.damageType,
            element: def.element,
            amount: def.baseAmount,
            abilityId: def.id,
          }),
        ),
      );
    }
    // Death from the damage event ends the target's effect chain. Statuses are
    // explicit and still use the same pipeline for every surviving target.
    if (!isAlive(target)) continue;
    for (const statusId of def.appliesStatusIds ?? []) {
      results.push(
        pipeline.resolveEvent(
          world,
          statusApplyEvent({ sourceId: caster.id, targetId: target.id, statusId, abilityId: def.id }),
        ),
      );
    }
    if (def.pull) applyAbilityPull(world, caster, target, def.pull);
  }
  return { results };
}

function rejected(actorId: string, abilityId: string, reason: string): AbilityActivationResult {
  return { actorId, abilityId, accepted: false, reason, results: [] };
}

/** Add presentation state only after the existing activation path accepted a cast. */
function withHeroAbilityFeedback(
  defs: DefinitionSet,
  actor: Actor,
  result: AbilityActivationResult,
  nowMs: number,
): AbilityActivationResult {
  const binding = heroAbilityDefinitionForActor(defs, actor, result.abilityId);
  if (!binding || !result.accepted) return result;
  const component = actor.components.heroAbilities ?? (actor.components.heroAbilities = {});
  recordHeroAbilityFeedback(component, result, binding, nowMs);
  return result;
}

/**
 * Request an ability activation. Invalid requests are rejected without starting a
 * cooldown. A successful timed cast starts its cooldown immediately; cancellation
 * does not refund it. Immediate casts resolve through `CombatPipeline` in this call.
 */
export function requestAbility(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  actorId: string,
  input: AbilityActionInput,
): AbilityActivationResult {
  const request = normalizeAction(input);
  const abilityId = request.abilityId;
  const actor = world.actors.get(actorId);
  if (!actor) return rejected(actorId, abilityId, `actor '${actorId}' is missing`);
  if (!isAlive(actor)) return rejected(actorId, abilityId, 'actor is dead');
  if (isStunned(actor)) return rejected(actorId, abilityId, 'actor is stunned');

  const def = resolveSkillAbilityDef(defs, actor, abilityId);
  if (!def) return rejected(actorId, abilityId, `unknown ability '${abilityId}'`);
  if (def.isExecution) {
    return rejected(actorId, abilityId, 'execution requires an explicit ExecuteEvent context');
  }
  if (def.attackType === 'projectile' && !projectileDefinitionForAbility(defs, def)) {
    return rejected(actorId, abilityId, `unknown projectile '${def.projectileId ?? ''}'`);
  }
  // An absent actor ability list is backward-compatible/open for generic actors;
  // an explicitly supplied list is authoritative.
  const actorDef = defs.actors.tryGet(actor.defId);
  if (actorDef?.abilityIds && !actorDef.abilityIds.includes(abilityId) && !isOwnedSkillAbility(defs, actor, abilityId)) {
    return rejected(actorId, abilityId, `actor '${actorId}' cannot use '${abilityId}'`);
  }
  const heroAccess = heroAbilityAccess(defs, actor, abilityId);
  if (heroAccess && !heroAccess.allowed) return rejected(actorId, abilityId, heroAccess.reason ?? 'hero ability is not active');
  if (actor.components.abilities?.cast) return rejected(actorId, abilityId, 'cast already in progress');
  const now = world.timeMs;
  if (abilityCooldownRemaining(actor, abilityId, now) > 0) {
    return rejected(actorId, abilityId, 'ability is on cooldown');
  }

  const selected = selectPrimary(world, actor, def, request);
  if (!selected.ok) return rejected(actorId, abilityId, selected.reason);
  if (selected.target) faceActor(actor, selected.target);
  else if (def.targeting === 'point') facePosition(actor, selected.pos);
  const cast: AbilityCastState = {
    abilityId,
    startedAtMs: now,
    completesAtMs: now + (def.castTimeMs ?? 0),
    ...(def.animationId !== undefined ? { animationId: def.animationId } : {}),
    ...(selected.target !== null ? { targetId: selected.target.id } : {}),
    targetPos: { ...selected.pos },
  };

  const component = abilityComponent(actor, true)!;
  if (!component.cooldowns) component.cooldowns = {};
  component.cooldowns[abilityId] = now + (def.cooldownMs ?? 0);
  if ((def.castTimeMs ?? 0) <= 0) {
    const resolution = resolveCast(world, defs, pipeline, actor, def, cast);
    return withHeroAbilityFeedback(defs, actor, { actorId, abilityId, accepted: true, ...resolution }, now);
  }
  component.cast = cast;
  return withHeroAbilityFeedback(
    defs,
    actor,
    { actorId, abilityId, accepted: true, cast: cloneCast(cast), results: [] },
    now,
  );
}

/**
 * Automatic/passive activation entry point. Only definitions explicitly marked
 * `autoCast: true` may use it; ordinary `requestAbility` remains available to
 * internal adapters, but the game exposes no active ability buttons; the separate
 * movement dodge is not an ability and does not use this entry point.
 */
export function requestAutoCast(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  actorId: string,
  input: AbilityActionInput,
): AbilityActivationResult {
  const abilityId = typeof input === 'string' ? input : input.abilityId;
  const actor = world.actors.get(actorId);
  const def = actor ? resolveSkillAbilityDef(defs, actor, abilityId) : defs.abilities.tryGet(abilityId);
  if (!def) return rejected(actorId, abilityId, `unknown ability '${abilityId}'`);
  const ownedAutomatic = actor !== undefined && isOwnedSkillAbility(defs, actor, abilityId);
  if (def.autoCast !== true && !ownedAutomatic) {
    return rejected(actorId, abilityId, `ability '${abilityId}' is not configured for automatic casting`);
  }
  return requestAbility(world, defs, pipeline, actorId, input);
}

/** Convenience API for simulation/adapters that already own a Simulation. */
export function activateAbility(
  sim: Simulation,
  actorId: string,
  input: AbilityActionInput,
): AbilityActivationResult {
  const defs = sim.definitions ?? sim.pipeline.definitions;
  if (!defs) return rejected(actorId, typeof input === 'string' ? input : input.abilityId, 'ability definitions are required');
  return requestAbility(sim.world, defs, sim.pipeline, actorId, input);
}

/**
 * Complete due casts in deterministic actor iteration order. Dead/stunned casters
 * cancel; due casts are removed before effects resolve so re-entrant input cannot
 * accidentally start a second cast in the same actor component.
 */
export function tickAbilityCasts(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
): AbilityResolution[] {
  const resolutions: AbilityResolution[] = [];
  for (const actor of [...world.actors.values()]) {
    const cast = actor.components.abilities?.cast;
    if (!cast) continue;
    if (!isAlive(actor) || isStunned(actor)) {
      cancelAbilityCast(actor);
      continue;
    }
    if (world.timeMs + 1e-9 < cast.completesAtMs) continue;
    cancelAbilityCast(actor);
    const actorDef = world.actors.get(actor.id);
    const def = actorDef ? resolveSkillAbilityDef(defs, actorDef, cast.abilityId) : defs.abilities.tryGet(cast.abilityId);
    if (!def || def.isExecution) continue;
    faceCastTarget(world, actor, def, cast);
    const resolution = resolveCast(world, defs, pipeline, actor, def, cast);
    resolutions.push({ actorId: actor.id, abilityId: cast.abilityId, ...resolution });
  }
  return resolutions;
}
