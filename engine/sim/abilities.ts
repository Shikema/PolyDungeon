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
import { isAlive, rememberEnemyAbilityCast } from './actor.js';
import { faceActor, facePosition } from './facing.js';
import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { CombatResult } from '../core/results.js';
import type { ProjectileInstance } from '../core/projectile.js';
import { isOwnedSkillAbility } from '../core/skillset.js';
import {
  abilityRegistryForActor,
  advanceHeroElementRotation,
  heroElementRotationChoice,
  resolveHeroAbilityDef,
} from './hero-elements.js';
import { damageEvent, healEvent, statusApplyEvent, statusRemoveEvent } from '../core/events.js';
import { projectileDefinitionForAbility, spawnProjectile } from './projectiles.js';
import { clamp, dist, type Vec2 } from '../core/math.js';
import { isStunned } from '../core/status.js';
import { segmentBlocked } from './collision.js';
import { isPursuitTarget } from './targeting.js';
import { applyPull, applyKnockback } from './pulls.js';
import type { AbilityAction, AbilityActionInput } from './input.js';
import type { Simulation } from './simulation.js';
import type { World } from './world.js';
import { heroAbilityDefinitionForActor, recordHeroAbilityFeedback } from './hero_abilities.js';
import { heroAbilityAccess } from '../core/hero_abilities.js';
import { spawnSummons } from './summons.js';
import { resolveStatusReactions } from './status-reactions.js';
import { heroEncounterLimitReached, markHeroEncounterUsed } from './hero-passives.js';
import { noteBaseKitBasicCast } from './base-kit-rules.js';
import { castBlocked, castInterrupted, castPaused } from './cast-control.js';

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
    ...(cast.element !== undefined ? { element: cast.element } : {}),
    ...(cast.targetId !== undefined ? { targetId: cast.targetId } : {}),
    ...(cast.targetPos !== undefined ? { targetPos: { ...cast.targetPos } } : {}),
    ...(cast.targetPool !== undefined ? { targetPool: [...cast.targetPool] } : {}),
    ...(cast.supportTargetId !== undefined ? { supportTargetId: cast.supportTargetId } : {}),
  };
}

function normalizeAction(input: AbilityActionInput): AbilityAction {
  if (typeof input === 'string') return { abilityId: input };
  return {
    abilityId: input.abilityId,
    ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
    ...(input.targetPos !== undefined ? { targetPos: { ...input.targetPos } } : {}),
    ...(input.targetPool !== undefined ? { targetPool: [...input.targetPool] } : {}),
  };
}

/** Return the authorization failure for an actor/ability pair, if any. */
function abilityAccessError(defs: DefinitionSet, actor: Actor, abilityId: string): string | undefined {
  const heroAccess = heroAbilityAccess(defs, actor, abilityId);
  // A hero binding is an additional allow-list boundary. In particular, the
  // map player's static basic-attack list must not reject current class kits.
  // Player actors fail closed when their definition is missing or has no list:
  // otherwise transferring a hero between scenes can expose every boss ability
  // in the scene's shared definition registry. Owned skills and explicit hero
  // bindings remain valid independent of that static list.
  const actorDef = defs.actors.tryGet(actor.defId);
  const ownedSkill = isOwnedSkillAbility(defs, actor, abilityId);
  // A restored snapshot can contain an arbitrary defId. Never let an enemy
  // definition's ability allow-list authorize an actor whose runtime kind is
  // player; only a genuine player definition can grant that static boundary.
  const listed = actor.kind === 'player'
    ? actorDef?.kind === 'player' && actorDef.team === 'player'
      && actorDef.abilityIds?.includes(abilityId) === true
    : actorDef?.abilityIds?.includes(abilityId) === true;
  if (!heroAccess && !ownedSkill
    && ((actor.kind === 'player' && !listed)
      || (actorDef?.abilityIds !== undefined && !listed))) {
    return `actor '${actor.id}' cannot use '${abilityId}'`;
  }
  if (heroAccess && !heroAccess.allowed) return heroAccess.reason ?? 'hero ability is not active';
  return undefined;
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

function inTargetPool(pool: readonly string[] | undefined, actor: Actor): boolean {
  return pool === undefined || pool.includes(actor.id);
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
    if (!inTargetPool(request.targetPool, target)) return { ok: false, reason: 'target is outside the requested target pool' };
    if (!inRange(world, caster, def, target.pos, target.radius)) return { ok: false, reason: 'target is out of range' };
    if (!hasLineOfSight(world, def, caster.pos, target.pos)) return { ok: false, reason: 'line of sight is blocked' };
    return { ok: true, target, pos: { ...target.pos } };
  }

  let best: Actor | null = null;
  let bestDistance = Infinity;
  let bestIsPursuit = false;
  for (const candidate of world.actors.values()) {
    if (!isAlive(candidate) || !eligible(caster, candidate, mode) || !inTargetPool(request.targetPool, candidate)) continue;
    const distance = dist(caster.pos, candidate.pos);
    if (!inRange(world, caster, def, candidate.pos, candidate.radius)) continue;
    if (!hasLineOfSight(world, def, caster.pos, candidate.pos)) continue;
    const pursuit = caster.team === 'enemy' && isPursuitTarget(caster, candidate);
    if (
      (pursuit && !bestIsPursuit) ||
      (pursuit === bestIsPursuit && (
        distance < bestDistance - 1e-9 ||
        (Math.abs(distance - bestDistance) <= 1e-9 && best !== null && candidate.id < best.id)
      ))
    ) {
      best = candidate;
      bestDistance = distance;
      bestIsPursuit = pursuit;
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
  targetPool?: readonly string[],
  targetId?: string,
): AutomaticAbilityTarget | undefined {
  const selected = selectPrimary(world, caster, def, {
    abilityId: def.id,
    ...(targetId !== undefined ? { targetId } : {}),
    ...(targetPos ? { targetPos: { ...targetPos } } : {}),
    ...(targetPool !== undefined ? { targetPool: [...targetPool] } : {}),
  });
  if (!selected.ok) return undefined;
  return { target: selected.target, pos: { ...selected.pos } };
}

function supportNeed(actor: Actor, def: AbilityDef): number {
  let need = 0;
  if ((def.healAmount ?? 0) > 0) need += Math.max(0, actor.maxHp - actor.hp) / Math.max(1, actor.maxHp);
  const statuses = actor.components.statuses ?? [];
  for (const statusId of def.cleanseStatusIds ?? []) {
    if (statuses.some((status) => status.statusId === statusId && status.remainingMs > 0)) need += 0.25;
  }
  for (const statusId of def.selfStatusIds ?? []) {
    if (!statuses.some((status) => status.statusId === statusId && status.remainingMs > 0)) need += 0.2;
  }
  return need;
}

function supportComboBonus(
  world: World,
  defs: DefinitionSet | undefined,
  caster: Actor,
  candidate: Actor,
  def: AbilityDef,
): number {
  if (!defs || !def.selfStatusIds?.length) return 0;
  const statuses = candidate.components.statuses ?? [];
  const kitOf = (actor: Actor | undefined): string | undefined =>
    actor ? defs.actors.tryGet(actor.defId)?.enemyKit?.subclassId : undefined;
  const casterKit = kitOf(caster);
  for (const buffId of def.selfStatusIds) {
    const buffDef = defs.statuses.tryGet(buffId);
    for (const other of statuses) {
      if (other.remainingMs <= 0 || other.sourceId === caster.id) continue;
      const otherDef = defs.statuses.tryGet(other.statusId);
      const reactions = [
        ...(buffDef?.reactions ?? []).filter((reaction) => reaction.withStatusId === other.statusId),
        ...(otherDef?.reactions ?? []).filter((reaction) => reaction.withStatusId === buffId),
      ];
      for (const reaction of reactions) {
        if (reaction.differentSourceOnly === true && other.sourceId === caster.id) continue;
        if (reaction.sameSubclassOnly === true) {
          const otherActor = world.actors.get(other.sourceId);
          const otherKit = kitOf(otherActor);
          if (!casterKit || !otherKit || casterKit !== otherKit) continue;
        }
        return 0.4;
      }
    }
  }
  return 0;
}

/**
 * Choose the neediest living ally for an independent support payload. The caster is
 * eligible too, so a healer can still support itself when no other mob needs help.
 */
export function automaticSupportTarget(
  world: World,
  caster: Actor,
  def: AbilityDef,
  defs?: DefinitionSet,
): Actor | undefined {
  if (def.supportTargeting !== 'nearestAlly') return undefined;
  let best: Actor | undefined;
  let bestNeed = 0;
  let bestDistance = Infinity;
  for (const candidate of world.actors.values()) {
    if (!isAlive(candidate) || candidate.team === 'neutral' || candidate.team !== caster.team) continue;
    const distance = dist(caster.pos, candidate.pos);
    if (!inRange(world, caster, def, candidate.pos, candidate.radius)) continue;
    if (!hasLineOfSight(world, def, caster.pos, candidate.pos)) continue;
    let need = supportNeed(candidate, def);
    // A support cast can complete a real status combo. Prefer an ally already
    // carrying a compatible status from another mob instead of buffing themselves.
    need += supportComboBonus(world, defs, caster, candidate, def);
    if (need <= 0) continue;
    const betterNeed = need > bestNeed + 1e-9;
    const equalNeed = Math.abs(need - bestNeed) <= 1e-9;
    const otherAllyPreferred = best !== undefined && best.id === caster.id && candidate.id !== caster.id;
    const sameAllyPreference = best !== undefined
      && (best.id === caster.id) === (candidate.id === caster.id)
      && (distance < bestDistance - 1e-9
        || (Math.abs(distance - bestDistance) <= 1e-9 && candidate.id < best.id));
    if (betterNeed || (equalNeed && (otherAllyPreferred || sameAllyPreference))) {
      best = candidate;
      bestNeed = need;
      bestDistance = distance;
    }
  }
  return best;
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
  const primary = cast.targetId ? world.actors.get(cast.targetId) : undefined;
  if (primary && def.targeting !== 'self' && !inTargetPool(cast.targetPool, primary)) return false;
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
  if (mode === 'self') {
    const radius = def.areaRadius ?? 0;
    const casterCentredAttack = def.areaOrigin === 'caster' && radius > 0
      && ((def.baseAmount ?? 0) > 0
        || (def.appliesStatusIds?.length ?? 0) > 0
        || (def.removeStatusIds?.length ?? 0) > 0
        || def.knockback !== undefined
        || def.pull !== undefined);
    if (!casterCentredAttack) return isAlive(caster) ? [caster] : [];
    // A self-targeted vortex/cone is still an attack on the opposing team. The
    // caster is the origin, not a damage target; caster buffs/heals are resolved
    // separately by resolveCasterSupport.
    const targets: Actor[] = [];
    for (const candidate of world.actors.values()) {
      if (!isAlive(candidate) || !opposing(caster, candidate) || !inTargetPool(cast.targetPool, candidate)) continue;
      if (dist(caster.pos, candidate.pos) <= radius + candidate.radius) targets.push(candidate);
    }
    return targets;
  }

  const primary = cast.targetId ? world.actors.get(cast.targetId) : undefined;
  if (cast.targetId && (!primary || !isAlive(primary) || !inTargetPool(cast.targetPool, primary))) return [];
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
      if (!isAlive(candidate) || !eligible(caster, candidate, mode) || !inTargetPool(cast.targetPool, candidate)) continue;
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
    if (!isAlive(candidate) || !eligible(caster, candidate, mode) || !inTargetPool(cast.targetPool, candidate)) continue;
    if (dist(center, candidate.pos) <= radius + candidate.radius) targets.push(candidate);
  }
  if (def.arcDeg !== undefined && def.arcDeg < 360) {
    const primary = cast.targetId ? world.actors.get(cast.targetId) : undefined;
    const aim = primary?.pos ?? cast.targetPos;
    if (aim) {
      const dx = aim.x - caster.pos.x;
      const dy = aim.y - caster.pos.y;
      const length = Math.hypot(dx, dy);
      if (length > 1e-9) {
        const ux = dx / length;
        const uy = dy / length;
        const minDot = Math.cos((def.arcDeg * Math.PI) / 360);
        return targets.filter((candidate) => {
          const vx = candidate.pos.x - caster.pos.x;
          const vy = candidate.pos.y - caster.pos.y;
          const candidateLength = Math.hypot(vx, vy);
          if (candidateLength <= 1e-9) return false;
          return (vx / candidateLength) * ux + (vy / candidateLength) * uy >= minDot - 1e-9;
        });
      }
    }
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
  includeActivationPayload = true,
  abilityRegistry: 'hero' | 'abilities' = 'abilities',
): CastResolution {
  if (!castTargetsStillValid(world, caster, def, cast)) return { results: [] };
  const results: CombatResult[] = [];
  const origin = cast.targetPos ? { ...cast.targetPos } : { ...caster.pos };

  const resolveSupport = (): void => {
    const supportTarget = cast.supportTargetId ? world.actors.get(cast.supportTargetId) : caster;
    if (!supportTarget || !isAlive(supportTarget)) return;
    if (def.supportTargeting === 'nearestAlly'
      && (supportTarget.team === 'neutral' || supportTarget.team !== caster.team)) return;
    if (def.supportTargeting === 'nearestAlly'
      && (!inRange(world, caster, def, supportTarget.pos, supportTarget.radius)
        || !hasLineOfSight(world, def, caster.pos, supportTarget.pos))) return;
    for (const statusId of def.selfStatusIds ?? []) {
      results.push(pipeline.resolveEvent(world, statusApplyEvent({
        sourceId: caster.id,
        targetId: supportTarget.id,
        statusId,
        abilityId: def.id,
      })));
      results.push(...resolveStatusReactions(world, defs, pipeline, supportTarget.id, statusId, caster.id, def.id));
    }
    const cleanseIds = new Set(def.cleanseStatusIds ?? []);
    if (def.cleanseDebuffs || def.cleanseMovementBlock) {
      const debuffKinds = new Set(['poison', 'curse', 'burn', 'slow', 'stun']);
      for (const status of supportTarget.components.statuses ?? []) {
        if (status.remainingMs <= 0) continue;
        const statusDef = defs.statuses.tryGet(status.statusId);
        const movementBlock = statusDef?.modifiers?.speedMult === 0 || statusDef?.kind === 'stun';
        const debuff = statusDef !== undefined && debuffKinds.has(statusDef.kind);
        if ((def.cleanseMovementBlock && movementBlock) || (def.cleanseDebuffs && debuff)) {
          cleanseIds.add(status.statusId);
        }
      }
    }
    for (const statusId of cleanseIds) {
      results.push(pipeline.resolveEvent(world, statusRemoveEvent({
        sourceId: caster.id,
        targetId: supportTarget.id,
        statusId,
      })));
    }
    if ((def.healAmount ?? 0) > 0) {
      results.push(pipeline.resolveEvent(world, healEvent({
        sourceId: caster.id,
        targetId: supportTarget.id,
        amount: def.healAmount!,
        abilityId: def.id,
        ...(def.healingCap !== undefined ? { healingCap: def.healingCap, healingCapKey: def.id } : {}),
      })));
    }
  };

  const resolveSummons = (): void => {
    if (!def.summon || def.summon.length === 0) return;
    const aimDeg = (Math.atan2(origin.y - caster.pos.y, origin.x - caster.pos.x) * 180) / Math.PI;
    const ids = spawnSummons(world, defs, pipeline, origin, caster.id, def.summon, aimDeg, {
      abilityId: def.id,
      summonCap: def.summonCap,
    });
    for (const id of ids) {
      for (const statusId of def.summonStatusIds ?? []) {
        results.push(pipeline.resolveEvent(world, statusApplyEvent({
          sourceId: caster.id,
          targetId: id,
          statusId,
          abilityId: def.id,
        })));
        results.push(...resolveStatusReactions(world, defs, pipeline, id, statusId, caster.id, def.id));
      }
    }
  };

  const resolveSelfDamage = (): void => {
    const fraction = def.selfDamageFraction ?? 0;
    if (fraction <= 0 || !isAlive(caster)) return;
    results.push(pipeline.resolveEvent(world, damageEvent({
      sourceId: caster.id,
      targetId: caster.id,
      damageType: def.damageType,
      element: def.element,
      amount: caster.maxHp * fraction,
      abilityId: def.id,
    })));
  };

  if (def.directSequence?.length) {
    for (const abilityId of def.directSequence) {
      const wave = abilityRegistry === 'hero'
        ? defs.heroCombatAbilities.tryGet(abilityId)
        : defs.abilities.tryGet(abilityId);
      if (!wave) continue;
      const resolution = resolveCast(world, defs, pipeline, caster, {
        ...wave,
        id: def.id,
        directSequence: undefined,
        autoCast: false,
      }, cast, false, abilityRegistry);
      results.push(...resolution.results);
    }
    if (includeActivationPayload) {
      resolveSupport();
      resolveSummons();
      resolveSelfDamage();
      pipeline.afterDirectCast?.(world, pipeline, caster, def, cast);
    }
    return { results };
  }

  if (def.attackType === 'projectile') {
    // directSequence is deliberately a direct-hit sequence. Projectiles have
    // their own later impact lifecycle and cannot be nested as instant waves.
    if (!includeActivationPayload) return { results: [] };
    const projectileDef = projectileDefinitionForAbility(defs, def);
    if (!projectileDef || !cast.targetPos) return { results: [] };
    const targetPos = cast.targetId ? world.actors.get(cast.targetId)?.pos ?? cast.targetPos : cast.targetPos;
    const projectile = spawnProjectile(world, projectileDef, def, caster, targetPos, cast.targetPool, cast.targetId);
    // Projectile hits retain their own status/pull payload. Caster support and
    // summons still belong to the activation, not to a later projectile impact.
    resolveSupport();
    resolveSummons();
    resolveSelfDamage();
    return { results, projectile };
  }

  for (const target of effectTargets(world, caster, def, cast)) {
    if (!isAlive(target)) continue;
    const hits = def.hits ?? 1;
    let directHitLanded = false;
    if (def.baseAmount > 0) {
      for (let hit = 0; hit < hits && isAlive(target); hit += 1) {
        const result = pipeline.resolveEvent(
          world,
          damageEvent({
            sourceId: caster.id,
            targetId: target.id,
            damageType: def.damageType,
            element: def.element,
            amount: def.baseAmount,
            abilityId: def.id,
          }),
        );
        results.push(result);
        if (result.kind === 'damage' && result.dealt > 0) directHitLanded = true;
      }
    }
    // Death from the damage event ends the target's effect chain. Statuses are
    // explicit and still use the same pipeline for every surviving target.
    if (!isAlive(target)) continue;
    for (const statusId of def.appliesStatusIds ?? []) {
      results.push(pipeline.resolveEvent(world, statusApplyEvent({
        sourceId: caster.id,
        targetId: target.id,
        statusId,
        abilityId: def.id,
      })));
      results.push(...resolveStatusReactions(world, defs, pipeline, target.id, statusId, caster.id, def.id));
    }
    for (const statusId of def.removeStatusIds ?? []) {
      results.push(pipeline.resolveEvent(world, statusRemoveEvent({
        sourceId: caster.id,
        targetId: target.id,
        statusId,
      })));
    }
    if (def.pull) applyAbilityPull(world, caster, target, def.pull);
    if (def.knockback && directHitLanded) {
      applyKnockback(world, {
        sourceId: caster.id,
        targetId: target.id,
        distance: def.knockback.distance,
        durationMs: def.knockback.durationMs,
      });
    }
  }
  if (includeActivationPayload) {
    resolveSupport();
    resolveSummons();
    resolveSelfDamage();
    pipeline.afterDirectCast?.(world, pipeline, caster, def, cast);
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
  if (actor.team === 'enemy' && castBlocked(actor, world.timeMs)) {
    return rejected(actorId, abilityId, 'enemy cast is feared, interrupted, or paused');
  }

  // Preserve the authored metadata/ownership reason before definition lookup:
  // metadata-only kits must not turn into an accidental shared-registry cast.
  const heroAccess = heroAbilityAccess(defs, actor, abilityId);
  if (heroAccess && !heroAccess.allowed) {
    return rejected(actorId, abilityId, heroAccess.reason ?? 'hero ability is not active');
  }
  const rotationChoice = heroElementRotationChoice(defs, actor, abilityId);
  const abilityRegistry = abilityRegistryForActor(defs, actor, abilityId);
  const def = resolveHeroAbilityDef(defs, actor, abilityId, rotationChoice?.element);
  if (!def) return rejected(actorId, abilityId, `unknown ability '${abilityId}'`);
  const selfCleanse = def.targeting === 'self' && (def.cleanseMovementBlock === true || def.cleanseDebuffs === true);
  if (isStunned(actor) && !selfCleanse) return rejected(actorId, abilityId, 'actor is stunned');
  if (def.isExecution) {
    return rejected(actorId, abilityId, 'execution requires an explicit ExecuteEvent context');
  }
  if (def.attackType === 'projectile' && !projectileDefinitionForAbility(defs, def)) {
    return rejected(actorId, abilityId, `unknown projectile '${def.projectileId ?? ''}'`);
  }
  const accessError = abilityAccessError(defs, actor, abilityId);
  if (accessError) return rejected(actorId, abilityId, accessError);
  if (actor.components.abilities?.cast) return rejected(actorId, abilityId, 'cast already in progress');
  const now = world.timeMs;
  if (abilityCooldownRemaining(actor, abilityId, now) > 0) {
    return rejected(actorId, abilityId, 'ability is on cooldown');
  }
  if (def.oncePerEncounter === true && heroEncounterLimitReached(actor, abilityId)) {
    return rejected(actorId, abilityId, 'once-per-encounter limit already reached');
  }

  // Pure summons are caster-centred even when an old adapter supplied a primary
  // target. Keep the established summon contract without weakening self-target
  // validation for ordinary attacks.
  const normalizedRequest = def.targeting === 'self' && def.baseAmount === 0 && (def.summon?.length ?? 0) > 0
    ? { abilityId }
    : request;
  const selected = selectPrimary(world, actor, def, normalizedRequest);
  if (!selected.ok) return rejected(actorId, abilityId, selected.reason);
  const supportTarget = automaticSupportTarget(world, actor, def, defs);
  if (selected.target) faceActor(actor, selected.target);
  else if (def.targeting === 'point') facePosition(actor, selected.pos);
  const cast: AbilityCastState = {
    abilityId,
    startedAtMs: now,
    completesAtMs: now + (def.castTimeMs ?? 0),
    ...(def.animationId !== undefined ? { animationId: def.animationId } : {}),
    ...(rotationChoice ? { element: rotationChoice.element } : {}),
    ...(selected.target !== null ? { targetId: selected.target.id } : {}),
    targetPos: { ...selected.pos },
    ...(normalizedRequest.targetPool !== undefined ? { targetPool: [...normalizedRequest.targetPool] } : {}),
    ...(supportTarget ? { supportTargetId: supportTarget.id } : {}),
  };

  const component = abilityComponent(actor, true)!;
  if (!component.cooldowns) component.cooldowns = {};
  component.cooldowns[abilityId] = now + (def.cooldownMs ?? 0);
  if (def.oncePerEncounter === true) markHeroEncounterUsed(actor, abilityId);
  rememberEnemyAbilityCast(actor, abilityId, now);
  // Instant basic hits need their cast identity before post-hit proc orchestration.
  noteBaseKitBasicCast(actor, abilityId, selected.target?.id, normalizedRequest.targetPool);
  if ((def.castTimeMs ?? 0) <= 0) {
    const resolution = resolveCast(world, defs, pipeline, actor, def, cast, true, abilityRegistry);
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
  const def = actor ? resolveHeroAbilityDef(defs, actor, abilityId) : defs.abilities.tryGet(abilityId);
  if (!def) return rejected(actorId, abilityId, `unknown ability '${abilityId}'`);
  const ownedAutomatic = actor !== undefined && isOwnedSkillAbility(defs, actor, abilityId);
  if (def.autoCast !== true && !ownedAutomatic) {
    return rejected(actorId, abilityId, `ability '${abilityId}' is not configured for automatic casting`);
  }
  const result = requestAbility(world, defs, pipeline, actorId, input);
  if (result.accepted && actor) advanceHeroElementRotation(actor, defs, abilityId);
  return result;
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
    if (actor.team === 'enemy' && castInterrupted(actor, world.timeMs)) {
      cancelAbilityCast(actor);
      continue;
    }
    if (actor.team === 'enemy' && castPaused(actor, world.timeMs)) continue;
    if (!isAlive(actor) || isStunned(actor)) {
      cancelAbilityCast(actor);
      continue;
    }
    if (world.timeMs + 1e-9 < cast.completesAtMs) continue;
    cancelAbilityCast(actor);
    // A saved or transferred cast must not bypass the same ownership boundary
    // as a newly requested activation. Enemy cast behavior remains unchanged.
    if (actor.kind === 'player' && abilityAccessError(defs, actor, cast.abilityId)) continue;
    const actorDef = world.actors.get(actor.id);
    const def = actorDef
      ? resolveHeroAbilityDef(defs, actorDef, cast.abilityId, cast.element)
      : defs.abilities.tryGet(cast.abilityId);
    if (!def || def.isExecution) continue;
    faceCastTarget(world, actor, def, cast);
    const abilityRegistry = actorDef ? abilityRegistryForActor(defs, actorDef, cast.abilityId) : 'abilities';
    const resolution = resolveCast(world, defs, pipeline, actor, def, cast, true, abilityRegistry);
    resolutions.push({ actorId: actor.id, abilityId: cast.abilityId, ...resolution });
  }
  return resolutions;
}
