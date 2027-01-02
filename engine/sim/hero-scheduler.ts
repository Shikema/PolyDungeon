// Deterministic hero-kit class changes and automatic-cast planning.
//
// This module owns scheduling/state only. Damage and other combat mechanics remain
// in the existing AbilityDef/combat pipeline. A metadata-only binding is planned for
// review but is never executed as a no-op combat cast.

import type { Actor } from './actor.js';
import { isAlive } from './actor.js';
import type { World } from './world.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import type { AbilityActionInput } from './input.js';
import {
  abilityCooldownRemaining,
  automaticAbilityTarget,
  requestAutoCast,
  type AbilityActivationResult,
  type AutomaticAbilityTarget,
} from './abilities.js';
import { dist } from '../core/math.js';
import { isStunned } from '../core/status.js';
import { SKILLSET_LIMITS } from '../core/skillset.js';
import {
  heroActiveAbilityIds,
  heroKitById,
  heroPassiveIds,
  type HeroAbilityDefinition,
  type HeroAbilitySlot,
  type HeroAbilityTrigger,
  type HeroKitDefinition,
} from '../core/hero_abilities.js';
import {
  heroEffectiveAbilityLevel,
  resetHeroProgressionForSubclass,
  syncHeroProgression,
} from './hero-progression.js';
import { abilityRegistryForActor, resolveHeroAbilityDef } from './hero-elements.js';
import { heroEncounterLimitReached, resetHeroEncounterState } from './hero-passives.js';
import { afterBaseKitActivation, planBaseKitAbilities, tickBaseKitPassives } from './base-kits.js';

export type HeroScheduleStatus =
  | 'ready'
  | 'metadata-only'
  | 'trigger-not-met'
  | 'cooldown'
  | 'no-target'
  | 'not-auto-cast'
  | 'cast-in-progress'
  | 'limit-reached'
  | 'encounter-limit-reached'
  | 'rejected'
  | 'cast';

export interface HeroAbilityPlanEntry {
  actorId: string;
  abilityId: string;
  kitId: string;
  slot: Exclude<HeroAbilitySlot, 'passive' | 'basic'>;
  priority: number;
  combat: boolean;
  /** Authored tier and ascension-adjusted tier for presentation/debug; never a new control. */
  level?: number;
  effectiveLevel?: number;
  ascended?: boolean;
  status: HeroScheduleStatus;
  reason?: string;
  targetId?: string;
  targetPos?: { x: number; y: number };
  input?: AbilityActionInput;
  triggerCooldownMs?: number;
  result?: AbilityActivationResult;
}

export interface HeroClassChangeResult {
  ok: boolean;
  reason?: string;
  previousSubclassId?: string;
  subclassId?: string;
  replacedAbilityIds?: string[];
  activeAbilityIds?: string[];
  preservedPassiveIds?: string[];
}

export interface HeroTriggerContext {
  world: World;
  defs: DefinitionSet;
  actor: Actor;
  target: Actor | null;
  targetPos?: { x: number; y: number };
  /** Scene-owned eligible actors; absent means the world pool. */
  targetPool?: readonly string[];
  def: AbilityDef;
}

function opposing(actor: Actor, candidate: Actor): boolean {
  return candidate.id !== actor.id && candidate.team !== 'neutral' && candidate.team !== actor.team;
}

function within(
  actor: Actor,
  candidate: Actor,
  radius: number | undefined,
  targetPool?: readonly string[],
): boolean {
  if (targetPool !== undefined && !targetPool.includes(candidate.id)) return false;
  return radius === undefined || dist(actor.pos, candidate.pos) <= radius + candidate.radius;
}

function activeStatus(actor: Actor | null, statusId: string): boolean {
  return !!actor && (actor.components.statuses ?? []).some((status) =>
    status.statusId === statusId && status.remainingMs > 0);
}

function hpRatio(actor: Actor): number {
  return actor.maxHp > 0 ? actor.hp / actor.maxHp : 0;
}

function countStatusEnemies(context: HeroTriggerContext, statusId: string, radius: number | undefined): number {
  let count = 0;
  for (const candidate of context.world.actors.values()) {
    if (!isAlive(candidate) || !opposing(context.actor, candidate) || !within(context.actor, candidate, radius, context.targetPool)) continue;
    if (activeStatus(candidate, statusId)) count += 1;
  }
  return count;
}

function countEnemies(context: HeroTriggerContext, radius: number | undefined): number {
  let count = 0;
  for (const candidate of context.world.actors.values()) {
    if (isAlive(candidate) && opposing(context.actor, candidate) && within(context.actor, candidate, radius, context.targetPool)) count += 1;
  }
  return count;
}

function alignedEnemies(context: HeroTriggerContext, radius: number | undefined): number {
  if (!context.target) return 0;
  const dx = context.target.pos.x - context.actor.pos.x;
  const dy = context.target.pos.y - context.actor.pos.y;
  const length = Math.hypot(dx, dy);
  if (length <= 1e-9) return 0;
  const ux = dx / length;
  const uy = dy / length;
  let count = 0;
  for (const candidate of context.world.actors.values()) {
    if (!isAlive(candidate) || !opposing(context.actor, candidate) || !within(context.actor, candidate, radius, context.targetPool)) continue;
    const vx = candidate.pos.x - context.actor.pos.x;
    const vy = candidate.pos.y - context.actor.pos.y;
    const candidateLength = Math.hypot(vx, vy);
    if (candidateLength <= 1e-9) continue;
    // A small deterministic angular tolerance is enough for planning; actual hit
    // geometry remains owned by the future combat mechanic.
    const dot = (vx / candidateLength) * ux + (vy / candidateLength) * uy;
    if (dot >= 0.985) count += 1;
  }
  return count;
}

/** Pure trigger evaluation shared by the planner and focused tests. */
export function evaluateHeroTrigger(
  trigger: HeroAbilityTrigger,
  context: HeroTriggerContext,
): { met: boolean; reason?: string } {
  if (trigger.allOf) {
    if (trigger.allOf.length === 0) return { met: false, reason: 'empty allOf trigger' };
    for (const child of trigger.allOf) {
      const result = evaluateHeroTrigger(child, context);
      if (!result.met) return result;
    }
    return { met: true };
  }
  if (trigger.anyOf) {
    if (trigger.anyOf.length === 0) return { met: false, reason: 'empty anyOf trigger' };
    for (const child of trigger.anyOf) {
      if (evaluateHeroTrigger(child, context).met) return { met: true };
    }
    return { met: false, reason: 'no anyOf condition matched' };
  }
  const now = context.world.timeMs;
  switch (trigger.when) {
    case 'always':
      return { met: true };
    case 'targetInRange':
      return { met: context.target !== null || context.targetPos !== undefined };
    case 'hpBelow':
      return { met: hpRatio(context.actor) <= (trigger.threshold ?? 1) };
    case 'hpAbove':
      return { met: hpRatio(context.actor) > (trigger.threshold ?? 0) };
    case 'targetHpBelow':
      return { met: context.target !== null && hpRatio(context.target) <= (trigger.threshold ?? 1) };
    case 'statusActive': {
      const carrier = trigger.target === 'self' || context.def.targeting === 'self' ? context.actor : context.target;
      return { met: activeStatus(carrier, trigger.statusId ?? '') };
    }
    case 'heroStatusActive':
      return { met: activeStatus(context.actor, trigger.statusId ?? '') };
    case 'heroDebuffActive': {
      const debuffKinds = new Set(['poison', 'curse', 'burn', 'slow', 'stun']);
      const met = (context.actor.components.statuses ?? []).some((status) => {
        if (status.remainingMs <= 0) return false;
        const kind = context.defs.statuses.tryGet(status.statusId)?.kind;
        return kind !== undefined && debuffKinds.has(kind);
      });
      return { met };
    }
    case 'statusCountAtLeast':
      return { met: countStatusEnemies(context, trigger.statusId ?? '', trigger.radius) >= (trigger.count ?? 1) };
    case 'enemyCountAtLeast':
      return { met: countEnemies(context, trigger.radius) >= (trigger.count ?? 1) };
    case 'enemyCasting': {
      for (const candidate of context.world.actors.values()) {
        if (isAlive(candidate) && opposing(context.actor, candidate) && within(context.actor, candidate, trigger.radius, context.targetPool)
          && candidate.components.abilities?.cast) return { met: true };
      }
      return { met: false };
    }
    case 'heroTargeted':
      // Actor targeting is owned by AI controllers, not by the hero scheduler. Do
      // not guess it from proximity; content can use an explicit close-enemy trigger.
      return { met: false, reason: 'heroTargeted requires an AI target marker' };
    case 'summonCount': {
      let count = 0;
      for (const summon of context.world.summons?.byId.values() ?? []) {
        if (summon.ownerId !== context.actor.id) continue;
        const actor = context.world.actors.get(summon.id);
        if (actor && isAlive(actor)) count += 1;
      }
      const expected = trigger.count ?? 1;
      const comparison = trigger.comparison ?? 'atLeast';
      const met = comparison === 'atMost' ? count <= expected : comparison === 'equal' ? count === expected : count >= expected;
      return { met };
    }
    case 'deadNearby': {
      const origin = context.targetPos ?? context.actor.pos;
      for (const candidate of context.world.actors.values()) {
        if (candidate.id === context.actor.id || candidate.alive) continue;
        if (context.targetPool !== undefined && !context.targetPool.includes(candidate.id)) continue;
        if (trigger.radius === undefined || dist(origin, candidate.pos) <= trigger.radius + candidate.radius) return { met: true };
      }
      return { met: false };
    }
    case 'moving':
      return { met: Math.hypot(context.actor.vel.x, context.actor.vel.y) > 1e-6 };
    case 'notMoving':
      return { met: Math.hypot(context.actor.vel.x, context.actor.vel.y) <= 1e-6 };
    case 'dodgeActive':
      return { met: (context.actor.components.dodge?.activeUntilMs ?? 0) > now };
    case 'aligned':
      return { met: alignedEnemies(context, trigger.radius) >= (trigger.count ?? 2) };
    default:
      return { met: false, reason: `unsupported trigger '${String(trigger.when)}'` };
  }
}

function slotRank(slot: HeroAbilitySlot): number {
  return slot === 'short' ? 0 : slot === 'ultimate' ? 1 : slot === 'basic' ? 2 : 3;
}

function compareBindings(a: HeroAbilityDefinition, b: HeroAbilityDefinition): number {
  return (a.priority ?? 0) - (b.priority ?? 0)
    || slotRank(a.slot) - slotRank(b.slot)
    || a.abilityId.localeCompare(b.abilityId);
}

function syntheticDefinition(
  binding: HeroAbilityDefinition,
  registered?: AbilityDef,
  resolved?: AbilityDef,
): AbilityDef {
  const source = resolved ?? registered;
  if (source) {
    return {
      ...source,
      targeting: binding.targeting ?? source.targeting,
      range: binding.range ?? source.range,
      requireLineOfSight: binding.requireLineOfSight ?? source.requireLineOfSight,
    };
  }
  return {
    id: binding.abilityId,
    damageType: 'pure',
    baseAmount: 0,
    targeting: binding.targeting ?? 'nearestEnemy',
    ...(binding.range !== undefined ? { range: binding.range } : {}),
    ...(binding.requireLineOfSight !== undefined ? { requireLineOfSight: binding.requireLineOfSight } : {}),
  };
}

function triggerHasCondition(trigger: HeroAbilityTrigger, condition: string): boolean {
  if (trigger.when === condition) return true;
  return (trigger.allOf ?? []).some((child) => triggerHasCondition(child, condition))
    || (trigger.anyOf ?? []).some((child) => triggerHasCondition(child, condition));
}

function findTriggerCondition(
  trigger: HeroAbilityTrigger,
  condition: string,
): HeroAbilityTrigger | undefined {
  if (trigger.when === condition) return trigger;
  for (const child of [...(trigger.allOf ?? []), ...(trigger.anyOf ?? [])]) {
    const found = findTriggerCondition(child, condition);
    if (found) return found;
  }
  return undefined;
}

function nearestTriggerTarget(
  world: World,
  actor: Actor,
  def: AbilityDef,
  trigger: HeroAbilityTrigger,
  targetPool: readonly string[] | undefined,
  predicate: (candidate: Actor) => boolean,
): AutomaticAbilityTarget | undefined {
  const candidates = [...world.actors.values()]
    .filter((candidate) => isAlive(candidate)
      && opposing(actor, candidate)
      && within(actor, candidate, trigger.radius, targetPool)
      && predicate(candidate))
    .sort((a, b) => dist(actor.pos, a.pos) - dist(actor.pos, b.pos) || a.id.localeCompare(b.id));
  for (const candidate of candidates) {
    const selected = def.targeting === 'point'
      ? automaticAbilityTarget(world, actor, def, candidate.pos, targetPool)
      : automaticAbilityTarget(world, actor, def, undefined, targetPool, candidate.id);
    if (selected) return selected;
  }
  return undefined;
}

function nearestDeadPosition(
  world: World,
  actor: Actor,
  targetPool?: readonly string[],
): { x: number; y: number } | undefined {
  const dead = [...world.actors.values()]
    .filter((candidate) => candidate.id !== actor.id && !candidate.alive
      && (targetPool === undefined || targetPool.includes(candidate.id)))
    .sort((a, b) => dist(actor.pos, a.pos) - dist(actor.pos, b.pos) || a.id.localeCompare(b.id));
  const target = dead[0];
  return target ? { ...target.pos } : undefined;
}

function resolvePlanTarget(
  world: World,
  actor: Actor,
  def: AbilityDef,
  trigger: HeroAbilityTrigger,
  targetPool?: readonly string[],
): AutomaticAbilityTarget | undefined {
  // Death-triggered zones are aimed at a corpse, not at a living target. Keep the
  // point deterministic and let the normal trigger evaluator enforce deadNearby.
  if (def.targeting === 'point' && triggerHasCondition(trigger, 'deadNearby')) {
    const pos = nearestDeadPosition(world, actor, targetPool);
    if (pos) return { target: null, pos };
  }
  // A condition that names a particular enemy must also choose that enemy. Otherwise
  // a taunt can land on the nearest bystander and a low-HP ultimate can inspect the
  // wrong target. If the condition is not met, retain normal nearest-target fallback
  // for composite triggers whose other branch may still be true.
  if (def.targeting !== 'self') {
    const casting = findTriggerCondition(trigger, 'enemyCasting');
    if (casting) {
      const selected = nearestTriggerTarget(
        world, actor, def, casting, targetPool,
        (candidate) => candidate.components.abilities?.cast !== undefined,
      );
      if (selected) return selected;
    }
    const lowHp = findTriggerCondition(trigger, 'targetHpBelow');
    if (lowHp) {
      const selected = nearestTriggerTarget(
        world, actor, def, lowHp, targetPool,
        (candidate) => hpRatio(candidate) <= (lowHp.threshold ?? 1),
      );
      if (selected) return selected;
    }
  }
  if (def.targeting !== 'point') return automaticAbilityTarget(world, actor, def, undefined, targetPool);
  // Other point abilities use the same nearest-enemy selection as the normal
  // runtime, then resolve the authored target point itself.
  const nearest = automaticAbilityTarget(world, actor, { ...def, targeting: 'nearestEnemy' }, undefined, targetPool);
  return nearest ? automaticAbilityTarget(world, actor, def, nearest.pos, targetPool) : undefined;
}

function planInput(
  def: AbilityDef,
  selected: AutomaticAbilityTarget | undefined,
  targetPool?: readonly string[],
): AbilityActionInput | undefined {
  const pool = targetPool !== undefined ? { targetPool: [...targetPool] } : {};
  // Self-centred AoE must capture the same scene pool as its primary selection;
  // returning a bare string would silently widen the later effect to all actors.
  if (def.targeting === 'self') return { abilityId: def.id, ...pool };
  if (!selected) return undefined;
  if (def.targeting === 'point') return { abilityId: def.id, targetPos: { ...selected.pos }, ...pool };
  return selected.target ? { abilityId: def.id, targetId: selected.target.id, ...pool } : undefined;
}

function planBinding(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  binding: HeroAbilityDefinition,
  targetPool?: readonly string[],
): HeroAbilityPlanEntry {
  const registered = binding.combat === false ? undefined
    : abilityRegistryForActor(defs, actor, binding.abilityId) === 'hero'
      ? defs.heroCombatAbilities.tryGet(binding.abilityId)
      : defs.abilities.tryGet(binding.abilityId);
  const resolved = binding.combat === false ? undefined : resolveHeroAbilityDef(defs, actor, binding.abilityId);
  const def = syntheticDefinition(binding, registered, resolved);
  const trigger = binding.trigger ?? { when: def.targeting === 'self' ? 'always' : 'targetInRange' };
  const selected = resolvePlanTarget(world, actor, def, trigger, targetPool);
  const input = planInput(def, selected, targetPool);
  const level = actor.components.heroProgression?.abilityLevels[binding.abilityId] ?? 0;
  const effectiveLevel = heroEffectiveAbilityLevel(actor, binding.abilityId, defs) ?? level;
  const base: HeroAbilityPlanEntry = {
    actorId: actor.id,
    abilityId: binding.abilityId,
    kitId: binding.kitId ?? '',
    slot: binding.slot as Exclude<HeroAbilitySlot, 'passive' | 'basic'>,
    priority: binding.priority ?? 0,
    combat: binding.combat !== false && registered !== undefined,
    ...(actor.components.heroProgression ? { level, effectiveLevel, ascended: effectiveLevel > level } : {}),
    status: 'ready',
    ...(selected?.target ? { targetId: selected.target.id } : {}),
    ...(selected?.pos ? { targetPos: { ...selected.pos } } : {}),
    ...(input ? { input } : {}),
    ...(trigger.cooldownMs !== undefined ? { triggerCooldownMs: trigger.cooldownMs } : {}),
  };
  if (!input && def.targeting !== 'self') return { ...base, status: 'no-target', reason: 'no deterministic target in range' };
  const triggerResult = evaluateHeroTrigger(trigger, {
    world,
    defs,
    actor,
    target: selected?.target ?? null,
    ...(selected?.pos ? { targetPos: selected.pos } : {}),
    ...(targetPool !== undefined ? { targetPool: [...targetPool] } : {}),
    def,
  });
  if (!triggerResult.met) {
    return { ...base, status: 'trigger-not-met', reason: triggerResult.reason ?? 'trigger condition not met' };
  }
  if (registered?.oncePerEncounter === true && heroEncounterLimitReached(actor, binding.abilityId)) {
    return {
      ...base,
      status: 'encounter-limit-reached',
      reason: 'once-per-encounter limit already reached',
    };
  }
  const now = world.timeMs;
  const triggerReadyAt = actor.components.heroAbilities?.triggerCooldowns?.[binding.abilityId] ?? 0;
  const abilityRemaining = registered ? abilityCooldownRemaining(actor, binding.abilityId, now) : 0;
  if (triggerReadyAt > now || abilityRemaining > 0) {
    return { ...base, status: 'cooldown', reason: 'ability or trigger cooldown is active' };
  }
  if (binding.combat === false || !registered) {
    return {
      ...base,
      status: 'metadata-only',
      reason: binding.combat === false ? 'combat mechanics are not implemented' : 'combat definition is not registered',
    };
  }
  if (registered.autoCast !== true) return { ...base, status: 'not-auto-cast', reason: 'combat definition is not autoCast' };
  return base;
}

/**
 * Plan all active short/ultimate bindings in stable actor-independent order. The
 * returned entries include metadata-only abilities so the complete 64-id roster can
 * be reviewed without pretending that its mechanics are live.
 */
function selfCleanseAbilityIds(actor: Actor, defs: DefinitionSet): Set<string> {
  const component = actor.components.heroAbilities;
  const progression = actor.components.heroProgression;
  const result = new Set<string>();
  for (const abilityId of heroActiveAbilityIds(actor, defs)) {
    if (progression && (progression.abilityLevels[abilityId] ?? 0) <= 0) continue;
    const binding = defs.heroAbilities?.find((candidate) =>
      candidate.abilityId === abilityId
      && candidate.heroClass === component?.heroClass
      && candidate.kitId === component?.subclassId);
    if (binding?.combat === false) continue;
    const def = abilityRegistryForActor(defs, actor, abilityId) === 'hero'
      ? defs.heroCombatAbilities.tryGet(abilityId)
      : defs.abilities.tryGet(abilityId);
    if (def?.targeting === 'self' && (def.cleanseMovementBlock === true || def.cleanseDebuffs === true)) {
      result.add(abilityId);
    }
  }
  return result;
}

export function planHeroAbilities(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  targetPool?: readonly string[],
): HeroAbilityPlanEntry[] {
  const component = actor.components.heroAbilities;
  if (!component?.heroClass || !isAlive(actor)) return [];
  if (!component.subclassId) return planBaseKitAbilities(world, defs, actor, targetPool);
  const stunned = isStunned(actor);
  const selfCleanses = stunned ? selfCleanseAbilityIds(actor, defs) : new Set<string>();
  if ((stunned && selfCleanses.size === 0) || (stunned && actor.components.abilities?.cast)) return [];
  if (actor.components.abilities?.cast) {
    const progression = actor.components.heroProgression;
    return heroActiveAbilityIds(actor, defs)
      .filter((abilityId) => !progression || (progression.abilityLevels[abilityId] ?? 0) > 0)
      .map((abilityId) => {
        const binding = defs.heroAbilities?.find((candidate) => candidate.abilityId === abilityId);
        const level = progression?.abilityLevels[abilityId] ?? 0;
        const effectiveLevel = heroEffectiveAbilityLevel(actor, abilityId, defs) ?? level;
        return {
          actorId: actor.id,
          abilityId,
          kitId: component.subclassId ?? '',
          slot: binding?.slot === 'ultimate' ? 'ultimate' : 'short',
          priority: binding?.priority ?? 0,
          combat: binding?.combat !== false,
          ...(progression ? { level, effectiveLevel, ascended: effectiveLevel > level } : {}),
          status: 'cast-in-progress' as const,
        };
      });
  }
  const active = new Set(heroActiveAbilityIds(actor, defs));
  const progression = actor.components.heroProgression;
  const bindings = (defs.heroAbilities ?? []).filter((binding) =>
    binding.heroClass === component.heroClass
    && binding.kitId === component.subclassId
    && active.has(binding.abilityId)
    && (binding.slot === 'short' || binding.slot === 'ultimate')
    && (!progression || (progression.abilityLevels[binding.abilityId] ?? 0) > 0)
    && (!stunned || selfCleanses.has(binding.abilityId)));
  return bindings.sort(compareBindings).map((binding) => planBinding(world, defs, actor, binding, targetPool));
}

/**
 * Execute only ready, combat-enabled plans through requestAutoCast. Metadata-only
 * entries are returned for inspection and never mutate cooldowns or combat state.
 */
export function tickHeroAbilities(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  targetPool?: readonly string[],
  dtMs: number = 1000 / 60,
): HeroAbilityPlanEntry[] {
  const entries: HeroAbilityPlanEntry[] = [];
  let acceptedCasts = 0;
  const actors = [...world.actors.values()]
    .filter((actor) => actor.components.heroAbilities?.heroClass)
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const actor of actors) {
    tickBaseKitPassives(world, defs, actor, dtMs, targetPool);
    for (const plan of planHeroAbilities(world, defs, actor, targetPool)) {
      if (plan.status !== 'ready' || !plan.input) {
        entries.push(plan);
        continue;
      }
      if (acceptedCasts >= SKILLSET_LIMITS.maxAutomaticCastsPerStep) {
        entries.push({ ...plan, status: 'limit-reached', reason: 'automatic cast limit reached for this step' });
        continue;
      }
      const result = requestAutoCast(world, defs, pipeline, actor.id, plan.input);
      if (!result.accepted) {
        entries.push({ ...plan, status: 'rejected', reason: result.reason, result });
        continue;
      }
      const component = actor.components.heroAbilities;
      if (component && !component.subclassId) {
        afterBaseKitActivation(world, defs, pipeline, actor, plan.abilityId, plan.input);
      }
      if (component) {
        component.triggerCooldowns ??= {};
        component.triggerCooldowns[plan.abilityId] = world.timeMs + (plan.triggerCooldownMs ?? 0);
      }
      acceptedCasts += 1;
      entries.push({ ...plan, status: 'cast', result });
    }
  }
  return entries;
}

/**
 * Change only the current subclass's short/ultimate membership. Kit passives are
 * derived from ownedSubclassIds and existing global skillset passives are untouched.
 * Class-bound cooldowns are reset at the boundary and the result is JSON-safe.
 */
export function changeHeroSubclass(
  actor: Actor,
  defs: DefinitionSet,
  subclassId: string,
): HeroClassChangeResult {
  const component = actor.components.heroAbilities;
  if (!component?.heroClass) return { ok: false, reason: 'actor is not configured as a hero' };
  const kit = heroKitById(defs, subclassId);
  if (!kit) return { ok: false, reason: `unknown hero subclass '${subclassId}'` };
  if (kit.hero !== component.heroClass) return { ok: false, reason: `subclass '${subclassId}' belongs to another hero` };
  const previousSubclassId = component.subclassId;
  const previousActive = heroActiveAbilityIds(actor, defs);
  const nextActive = [...kit.shortIds, kit.ultimateId];
  if (previousSubclassId === subclassId) {
    // Re-selecting the current kit is a synchronization, not a reset. This also
    // repairs legacy active-id lists without moving the kit's start level.
    component.activeAbilityIds = nextActive;
    if (actor.components.heroProgression) syncHeroProgression(actor, defs);
    return {
      ok: true,
      previousSubclassId,
      subclassId,
      replacedAbilityIds: [],
      activeAbilityIds: [...nextActive],
      preservedPassiveIds: heroPassiveIds(actor, defs),
    };
  }

  // If kits were previously represented as owned skills, remove class-bound entries;
  // passive-only skills and global upgrades remain untouched.
  const classBoundAbilityIds = new Set((defs.heroKits ?? []).flatMap((candidate) => [
    ...candidate.shortIds,
    candidate.ultimateId,
  ]));
  const skillset = actor.components.skillset;
  if (skillset) {
    for (const [skillId] of Object.entries(skillset.skills)) {
      const progression = defs.skills.tryGet(skillId);
      if (progression?.abilityId && classBoundAbilityIds.has(progression.abilityId)) {
        delete skillset.skills[skillId];
        delete skillset.triggerCooldowns[skillId];
      }
    }
  }
  const resetIds = new Set([...classBoundAbilityIds, ...previousActive, ...nextActive]);
  component.triggerCooldowns ??= {};
  for (const abilityId of resetIds) {
    delete component.triggerCooldowns[abilityId];
    if (actor.components.abilities?.cooldowns) delete actor.components.abilities.cooldowns[abilityId];
  }
  component.ownedSubclassIds = [...new Set([
    ...(component.ownedSubclassIds ?? []),
    ...(previousSubclassId ? [previousSubclassId] : []),
    subclassId,
  ])].sort((a, b) => a.localeCompare(b));
  component.subclassId = subclassId;
  component.activeAbilityIds = nextActive;
  // A kit change is a new combat loadout: do not carry another kit's proc counter
  // or per-encounter healing budget into the replacement kit. Persistent rotation
  // and passive ownership remain serializable hero state, as covered by Mage tests.
  resetHeroEncounterState(actor);
  resetHeroProgressionForSubclass(actor, defs, previousSubclassId, subclassId);
  return {
    ok: true,
    previousSubclassId,
    subclassId,
    replacedAbilityIds: previousActive,
    activeAbilityIds: [...nextActive],
    preservedPassiveIds: heroPassiveIds(actor, defs),
  };
}
