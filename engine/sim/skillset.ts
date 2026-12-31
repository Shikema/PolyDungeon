// Runtime owned-skill acquisition, bounded authored synergies and automatic triggers.
// All activations go through requestAbility/requestAutoCast and the existing combat
// pipeline. This module contains gameplay state only, never DOM or renderer objects.

import type { Actor } from './actor.js';
import { isAlive, isGroundEffectActor } from './actor.js';
import type { World } from './world.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import {
  SKILLSET_LIMITS,
  isOwnedSkillAbility,
  ownedSkillTrigger,
  resolveSkillAbilityDef,
  type OwnedSkillState,
  type SkillLevelDef,
  type SkillProgressionDef,
  type SkillsetComponent,
  type SkillSynergyDef,
} from '../core/skillset.js';
import { dist } from '../core/math.js';
import { requestAbility } from './abilities.js';
import { segmentBlocked } from './collision.js';

export interface SkillAcquisitionResult {
  ok: boolean;
  skillId: string;
  level: number;
  reason?: string;
  capped?: boolean;
  /** Newly crafted synergy result ids, in deterministic craft order. */
  synergies: string[];
}

export interface SkillCombinationResult {
  ok: boolean;
  crafted: string[];
  reason?: string;
}

export interface SkillActivation {
  actorId: string;
  skillId: string;
  abilityId: string;
}

function ensureSkillset(actor: Actor): SkillsetComponent {
  if (!actor.components.skillset) {
    actor.components.skillset = { skills: {}, triggerCooldowns: {}, synergyCrafts: 0 };
  }
  const component = actor.components.skillset;
  if (!component.skills) component.skills = {};
  if (!component.triggerCooldowns) component.triggerCooldowns = {};
  if (!Number.isInteger(component.synergyCrafts) || component.synergyCrafts < 0) component.synergyCrafts = 0;
  return component;
}

function copyLevelEffects(level: SkillLevelDef): Pick<OwnedSkillState, 'passive' | 'ability'> {
  return {
    ...(level.passive ? { passive: { ...level.passive } } : {}),
    ...(level.ability ? { ability: { ...level.ability } } : {}),
  };
}

function stateForLevel(
  progression: SkillProgressionDef,
  levelNumber: number,
  origin: OwnedSkillState['origin'],
  depth: number,
): OwnedSkillState {
  const level = progression.levels[levelNumber - 1];
  if (!level) throw new Error(`skill '${progression.id}' has no level ${levelNumber}`);
  return { level: levelNumber, origin, depth, ...copyLevelEffects(level) };
}

/**
 * Re-fold mutable snapshots from immutable current definitions. This is also the
 * migration path for older JSON that stored levels but not folded passive/ability
 * values. Unknown ids remain inert rather than becoming usable content.
 */
export function normalizeSkillset(actor: Actor, defs: DefinitionSet): void {
  const component = actor.components.skillset;
  if (!component) return;
  ensureSkillset(actor);
  for (const [skillId, state] of Object.entries(component.skills)) {
    const progression = defs.skills.tryGet(skillId);
    if (!progression || !Number.isInteger(state.level) || state.level < 1 || state.level > progression.maxLevel) continue;
    const folded = stateForLevel(progression, state.level, state.origin === 'synergy' ? 'synergy' : 'acquired', state.depth);
    component.skills[skillId] = { ...state, ...folded };
  }
}

/** Read-only view data for HUD/debug adapters; no definitions or functions leak. */
export function skillsetView(actor: Actor): Array<{
  id: string;
  level: number;
  origin: OwnedSkillState['origin'];
  depth: number;
}> {
  return Object.entries(actor.components.skillset?.skills ?? {})
    .map(([id, state]) => ({ id, level: state.level, origin: state.origin, depth: state.depth }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function recipeDepth(recipe: SkillSynergyDef, skills: Record<string, OwnedSkillState>): number {
  let depth = 1;
  for (const input of recipe.inputs) depth = Math.max(depth, (skills[input]?.depth ?? 0) + 1);
  return depth;
}

function canCraft(
  actor: Actor,
  defs: DefinitionSet,
  recipe: SkillSynergyDef,
): { ok: true; depth: number } | { ok: false; reason: string } {
  const component = ensureSkillset(actor);
  const skills = component.skills;
  if (!recipe.inputs.every((input) => skills[input])) return { ok: false, reason: 'authored inputs are not all owned' };
  const progression = defs.skills.tryGet(recipe.id);
  if (!progression || progression.synergyOnly !== true) return { ok: false, reason: 'recipe result is not a synergy-only skill' };
  if (progression.abilityId !== recipe.resultAbilityId) return { ok: false, reason: 'recipe result ability does not match its progression definition' };
  if (skills[recipe.id]) return { ok: false, reason: 'recipe result is already owned' };
  for (const [skillId, minLevel] of Object.entries(recipe.requiredLevels ?? {})) {
    const level = skills[skillId]?.level ?? 0;
    if (level < minLevel) return { ok: false, reason: `recipe requires '${skillId}' level ${minLevel}` };
  }
  if (Object.keys(skills).length >= SKILLSET_LIMITS.maxOwnedSkills) return { ok: false, reason: 'owned-skill cap reached' };
  if (component.synergyCrafts >= SKILLSET_LIMITS.maxSynergyCrafts) return { ok: false, reason: 'synergy craft cap reached' };
  const depth = recipeDepth(recipe, skills);
  const limit = Math.min(recipe.maxDepth ?? SKILLSET_LIMITS.maxSynergyDepth, SKILLSET_LIMITS.maxSynergyDepth);
  if (depth > limit) return { ok: false, reason: `recipe exceeds maxDepth ${limit}` };
  return { ok: true, depth };
}

/**
 * Craft only explicitly authored recipes. The loop deliberately revisits the
 * catalog after each craft so a synergy result can feed a later authored recipe;
 * the depth, owned-skill and craft caps make that recursion finite. Inputs remain
 * owned, authored requiredLevels are minimum current levels (not consumption costs),
 * and each result recipe can craft only once per actor. Existing owned synergies are
 * retained during JSON normalization; level costs gate new crafts, not old saves.
 */
export function combineOwnedSkills(actor: Actor, defs: DefinitionSet): SkillCombinationResult {
  const component = ensureSkillset(actor);
  const crafted: string[] = [];
  const recipes = [...defs.synergies.all()].sort((a, b) => a.id.localeCompare(b.id));
  while (crafted.length < SKILLSET_LIMITS.maxSynergyCrafts) {
    let progressed = false;
    for (const recipe of recipes) {
      if (crafted.length >= SKILLSET_LIMITS.maxSynergyCrafts) break;
      const check = canCraft(actor, defs, recipe);
      if (!check.ok) continue;
      const progression = defs.skills.get(recipe.id);
      component.skills[recipe.id] = stateForLevel(progression, 1, 'synergy', check.depth);
      component.synergyCrafts += 1;
      crafted.push(recipe.id);
      progressed = true;
      // Restart in id order after every result; this makes recursive crafting
      // independent of object insertion order.
      break;
    }
    if (!progressed) break;
  }
  return { ok: crafted.length > 0, crafted };
}

/** Grant level 1 or one explicit reacquisition level, never beyond maxLevel. */
export function acquireSkill(actor: Actor, defs: DefinitionSet, skillId: string): SkillAcquisitionResult {
  const progression = defs.skills.tryGet(skillId);
  if (!progression) return { ok: false, skillId, level: 0, reason: `unknown skill '${skillId}'`, synergies: [] };
  if (progression.synergyOnly === true) {
    return { ok: false, skillId, level: actor.components.skillset?.skills[skillId]?.level ?? 0, reason: 'synergy results require an authored recipe', synergies: [] };
  }
  if (!isAlive(actor)) return { ok: false, skillId, level: 0, reason: 'actor is dead', synergies: [] };
  const component = ensureSkillset(actor);
  const existing = component.skills[skillId];
  const level = existing?.level ?? 0;
  if (level >= progression.maxLevel) {
    return { ok: false, skillId, level, reason: 'skill level cap reached', capped: true, synergies: [] };
  }
  if (!existing && Object.keys(component.skills).length >= SKILLSET_LIMITS.maxOwnedSkills) {
    return { ok: false, skillId, level, reason: 'owned-skill cap reached', synergies: [] };
  }
  const nextLevel = level + 1;
  component.skills[skillId] = stateForLevel(progression, nextLevel, existing?.origin ?? 'acquired', existing?.depth ?? 0);
  // A new level gets a fresh trigger opportunity; the ability's own absolute
  // cooldown is still enforced by requestAbility and is never refunded here.
  delete component.triggerCooldowns[skillId];
  const combination = combineOwnedSkills(actor, defs);
  return { ok: true, skillId, level: nextLevel, synergies: combination.crafted };
}

function opposing(caster: Actor, target: Actor): boolean {
  return target.team !== 'neutral' && target.team !== caster.team;
}

function automaticTarget(
  world: World,
  actor: Actor,
  def: AbilityDef,
): Actor | undefined {
  if (def.targeting === 'self') return actor;
  let best: Actor | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of world.actors.values()) {
    if (candidate.id === actor.id || !isAlive(candidate) || isGroundEffectActor(candidate) || !opposing(actor, candidate)) continue;
    const distance = dist(actor.pos, candidate.pos);
    if (def.range !== undefined && distance > def.range + candidate.radius) continue;
    if (def.requireLineOfSight === true && segmentBlocked(world.obstacles, actor.pos, candidate.pos, 0)) continue;
    if (distance < bestDistance - 1e-9 || (best && Math.abs(distance - bestDistance) <= 1e-9 && candidate.id < best.id)) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function conditionMet(
  actor: Actor,
  target: Actor,
  def: AbilityDef,
  trigger: NonNullable<SkillLevelDef['trigger']>,
): boolean {
  if (trigger.when === 'hpBelow') {
    return actor.maxHp > 0 && actor.hp / actor.maxHp <= (trigger.threshold ?? 1);
  }
  if (trigger.when === 'statusActive') {
    const carrier = def.targeting === 'self' ? actor : target;
    return (carrier.components.statuses ?? []).some((status) =>
      status.statusId === trigger.statusId && status.remainingMs > 0);
  }
  return true;
}

/**
 * Automatic owned-skill scheduler. It runs once per fixed step, in stable actor and
 * skill order, and never reads keyboard/touch/UI input. The per-step cap prevents a
 * large owned set from producing an unbounded burst in one simulation step.
 */
export function tickSkillset(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
): SkillActivation[] {
  const activations: SkillActivation[] = [];
  const actors = [...world.actors.values()].sort((a, b) => a.id.localeCompare(b.id));
  for (const actor of actors) {
    const component = actor.components.skillset;
    if (!component || !isAlive(actor) || actor.components.abilities?.cast) continue;
    const skillIds = Object.keys(component.skills).sort();
    for (const skillId of skillIds) {
      if (activations.length >= SKILLSET_LIMITS.maxAutomaticCastsPerStep) return activations;
      const owned = ownedSkillTrigger(defs, actor, skillId);
      if (!owned) continue;
      const { progression, level } = owned;
      const trigger = level.trigger!;
      const readyAt = component.triggerCooldowns[skillId] ?? 0;
      if (readyAt > world.timeMs) continue;
      const abilityId = progression.abilityId!;
      const def = resolveSkillAbilityDef(defs, actor, abilityId);
      if (!def) continue;
      const target = automaticTarget(world, actor, def);
      if (!target || !conditionMet(actor, target, def, trigger)) continue;
      const result = requestAbility(world, defs, pipeline, actor.id, { abilityId, targetId: target.id });
      if (!result.accepted) continue;
      component.triggerCooldowns[skillId] = world.timeMs + (trigger.cooldownMs ?? 0);
      activations.push({ actorId: actor.id, skillId, abilityId });
    }
  }
  return activations;
}

/** Expose whether an ability is owned without requiring callers to inspect records. */
export function ownsAbility(actor: Actor, defs: DefinitionSet, abilityId: string): boolean {
  return isOwnedSkillAbility(defs, actor, abilityId);
}
