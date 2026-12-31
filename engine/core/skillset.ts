// Data-driven owned-skill progression and authored synergy contracts.
// This module is deliberately DOM-free. Runtime acquisition/scheduling lives in
// engine/sim/skillset.ts; definitions here contain no balance hidden in code.

import type { Actor } from '../sim/actor.js';
import type { AbilityDef, DefinitionSet, StatusModifiers } from './definitions.js';

/** Numeric passive modifiers folded into the owned skill's current level. */
export type SkillPassiveModifiers = StatusModifiers;

/** Ability values overridden by a skill level; omitted values inherit AbilityDef. */
export interface SkillAbilityOverride {
  baseAmount?: number;
  cooldownMs?: number;
  range?: number;
  areaRadius?: number;
}

export type SkillTriggerCondition = 'targetInRange' | 'hpBelow' | 'statusActive';

/**
 * A gameplay condition that can start an owned ability without an input action.
 * `statusActive` checks the primary target (or the caster for a self ability). It is
 * deliberately a current-state condition, not an unbounded event queue: the trigger
 * cooldown bounds repeated activation while the status is present.
 */
export interface SkillTriggerDef {
  when: SkillTriggerCondition;
  /** HP fraction for hpBelow, in the inclusive range 0..1. */
  threshold?: number;
  /** Required status id for statusActive. */
  statusId?: string;
  /** Absolute-time trigger cooldown; the ability's own cooldown also applies. */
  cooldownMs?: number;
}

export interface SkillLevelDef {
  level: number;
  /** Persistent passive effect while this skill is owned at this level. */
  passive?: SkillPassiveModifiers;
  /** Folded ability overrides used by the normal ability activation pipeline. */
  ability?: SkillAbilityOverride;
  /** Optional automatic activation condition. Passive-only levels omit it. */
  trigger?: SkillTriggerDef;
}

/**
 * An owned skill and its explicit level cap. `id` is the owned-skill identity;
 * `abilityId` optionally points at the ability activated by its trigger.
 * Synergy results use `synergyOnly: true` and cannot be granted directly.
 */
export interface SkillProgressionDef {
  id: string;
  abilityId?: string;
  maxLevel: number;
  levels: SkillLevelDef[];
  synergyOnly?: boolean;
}

/**
 * An authored recipe. Inputs are exact owned-skill ids and remain owned; a recipe
 * crafts its result once. Inputs may themselves be synergy results, enabling a
 * bounded authored chain rather than an all-pairs combination engine.
 */
export interface SkillSynergyDef {
  /** Result owned-skill id; must have a synergyOnly SkillProgressionDef. */
  id: string;
  inputs: string[];
  resultAbilityId: string;
  /**
   * Authored level costs for owned inputs. Keys are skill ids and values are the
   * minimum current level required to craft this recipe. Inputs remain owned.
   * Omitting this field preserves the original ownership-only recipe contract.
   */
  requiredLevels?: Record<string, number>;
  /** Maximum recursive depth allowed for this recipe (base skills have depth 0). */
  maxDepth?: number;
}

/** Serializable state for one owned skill. Folded values survive JSON restores. */
export interface OwnedSkillState {
  level: number;
  origin: 'acquired' | 'synergy';
  /** Base acquisitions have depth 0; each synergy result increases depth by one. */
  depth: number;
  /** Current level's persistent modifiers, folded from SkillLevelDef.passive. */
  passive?: SkillPassiveModifiers;
  /** Current level's ability overrides, folded from SkillLevelDef.ability. */
  ability?: SkillAbilityOverride;
}

/** Optional actor component; no renderer or DOM objects are stored here. */
export interface SkillsetComponent {
  skills: Record<string, OwnedSkillState>;
  /** Absolute ready-at timestamps, keyed by owned skill id. */
  triggerCooldowns: Record<string, number>;
  /** Number of authored synergy crafts; enforces the session-level abuse bound. */
  synergyCrafts: number;
}

/** Explicit engine limits, separate from authored content and balance values. */
export const SKILLSET_LIMITS = {
  maxOwnedSkills: 12,
  maxSynergyDepth: 3,
  maxSynergyCrafts: 8,
  maxAutomaticCastsPerStep: 4,
} as const;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonNegative(value: unknown): value is number {
  return finite(value) && value >= 0;
}

function validateModifiers(value: unknown, path: string, errs: string[]): void {
  const modifiers = record(value);
  if (!modifiers) {
    errs.push(`${path} must be an object when present`);
    return;
  }
  for (const key of ['speedMult', 'damageTakenMult', 'damageDealtMult'] as const) {
    if (modifiers[key] !== undefined && !nonNegative(modifiers[key])) {
      errs.push(`${path}.${key} must be a finite number >= 0`);
    }
  }
}

function validateOverride(value: unknown, path: string, errs: string[]): void {
  const override = record(value);
  if (!override) {
    errs.push(`${path} must be an object when present`);
    return;
  }
  for (const key of ['baseAmount', 'cooldownMs', 'range', 'areaRadius'] as const) {
    if (override[key] !== undefined && !nonNegative(override[key])) {
      errs.push(`${path}.${key} must be a finite number >= 0`);
    }
  }
}

function validateTrigger(value: unknown, path: string, errs: string[]): void {
  const trigger = record(value);
  if (!trigger) {
    errs.push(`${path} must be an object when present`);
    return;
  }
  if (trigger.when !== 'targetInRange' && trigger.when !== 'hpBelow' && trigger.when !== 'statusActive') {
    errs.push(`${path}.when must be targetInRange, hpBelow or statusActive`);
  }
  if (trigger.cooldownMs !== undefined && !nonNegative(trigger.cooldownMs)) {
    errs.push(`${path}.cooldownMs must be a finite number >= 0`);
  }
  if (trigger.when === 'hpBelow' && (!finite(trigger.threshold) || trigger.threshold < 0 || trigger.threshold > 1)) {
    errs.push(`${path}.threshold is required for hpBelow and must be in 0..1`);
  }
  if (trigger.when === 'statusActive' && (typeof trigger.statusId !== 'string' || trigger.statusId.length === 0)) {
    errs.push(`${path}.statusId is required for statusActive`);
  }
}

export function validateSkillProgressionDef(def: unknown): string[] {
  const errs: string[] = [];
  const d = record(def);
  if (!d) return ['expected object'];
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  if (d.abilityId !== undefined && (typeof d.abilityId !== 'string' || d.abilityId.length === 0)) {
    errs.push('abilityId must be a non-empty string when present');
  }
  if (!Number.isInteger(d.maxLevel) || (d.maxLevel as number) < 1) {
    errs.push('maxLevel must be a positive integer');
  }
  if (d.synergyOnly !== undefined && typeof d.synergyOnly !== 'boolean') {
    errs.push('synergyOnly must be boolean when present');
  }
  if (!Array.isArray(d.levels)) {
    errs.push('levels must be an array');
    return errs;
  }
  const maxLevel = typeof d.maxLevel === 'number' ? d.maxLevel : 0;
  if (d.levels.length !== maxLevel) errs.push('levels must contain exactly maxLevel entries');
  d.levels.forEach((raw, index) => {
    const path = `levels[${index}]`;
    const level = record(raw);
    if (!level) {
      errs.push(`${path} must be an object`);
      return;
    }
    if (level.level !== index + 1) errs.push(`${path}.level must equal ${index + 1}`);
    if (level.passive !== undefined) validateModifiers(level.passive, `${path}.passive`, errs);
    if (level.ability !== undefined) validateOverride(level.ability, `${path}.ability`, errs);
    if (level.trigger !== undefined) validateTrigger(level.trigger, `${path}.trigger`, errs);
    if (level.trigger !== undefined && typeof d.abilityId !== 'string') {
      errs.push(`${path}.trigger requires abilityId`);
    }
  });
  return errs;
}

export function validateSkillSynergyDef(def: unknown): string[] {
  const errs: string[] = [];
  const d = record(def);
  if (!d) return ['expected object'];
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  if (typeof d.resultAbilityId !== 'string' || d.resultAbilityId.length === 0) {
    errs.push('resultAbilityId must be a non-empty string');
  }
  if (!Array.isArray(d.inputs) || d.inputs.length < 2
    || d.inputs.some((id) => typeof id !== 'string' || id.length === 0)
    || new Set(d.inputs).size !== d.inputs.length) {
    errs.push('inputs must contain at least two unique non-empty skill ids');
  }
  if (d.maxDepth !== undefined && (!Number.isInteger(d.maxDepth) || (d.maxDepth as number) < 1)) {
    errs.push('maxDepth must be a positive integer when present');
  }
  if (d.requiredLevels !== undefined) {
    const required = record(d.requiredLevels);
    if (!required) {
      errs.push('requiredLevels must be an object when present');
    } else {
      const entries = Object.entries(required);
      if (entries.length === 0) errs.push('requiredLevels must contain at least one skill level when present');
      for (const [skillId, level] of entries) {
        if (skillId.length === 0 || !Number.isInteger(level) || (level as number) < 1) {
          errs.push(`requiredLevels.${skillId || '<empty>'} must be a positive integer level`);
        }
      }
    }
  }
  return errs;
}

/** Resolve an ability with the current owned level's explicit overrides. */
export function resolveSkillAbilityDef(
  defs: DefinitionSet,
  actor: Actor,
  abilityId: string,
): AbilityDef | undefined {
  const base = defs.abilities.tryGet(abilityId);
  if (!base) return undefined;
  const skills = actor.components.skillset?.skills;
  if (!skills) return base;
  for (const skillId of Object.keys(skills).sort()) {
    const state = skills[skillId];
    const progression = defs.skills.tryGet(skillId);
    if (progression?.abilityId !== abilityId || !state.ability) continue;
    return { ...base, ...state.ability };
  }
  return base;
}

/** True when an ability is granted by an owned skill, including synergy results. */
export function isOwnedSkillAbility(defs: DefinitionSet, actor: Actor, abilityId: string): boolean {
  const skills = actor.components.skillset?.skills;
  if (!skills) return false;
  return Object.keys(skills).some((skillId) => defs.skills.tryGet(skillId)?.abilityId === abilityId);
}

/** Current trigger data for an owned skill, or undefined for passive-only skills. */
export function ownedSkillTrigger(
  defs: DefinitionSet,
  actor: Actor,
  skillId: string,
): { progression: SkillProgressionDef; level: SkillLevelDef; state: OwnedSkillState } | undefined {
  const state = actor.components.skillset?.skills[skillId];
  const progression = defs.skills.tryGet(skillId);
  if (!state || !progression) return undefined;
  const level = progression.levels[state.level - 1];
  if (!level?.trigger || !progression.abilityId) return undefined;
  return { progression, level, state };
}

/** Validate references and reject cycles/too-deep authored synergy graphs. */
export function validateSkillSynergyGraph(defs: Pick<DefinitionSet, 'skills' | 'synergies'>): string[] {
  const errs: string[] = [];
  const synergies = defs.synergies.all();
  const byResult = new Map(synergies.map((synergy) => [synergy.id, synergy]));
  // The authored catalog is intentionally small and bounded; a stack-based DFS
  // keeps cycle reporting straightforward and avoids memoizing a partial cycle.
  const depth = (skillId: string, stack: readonly string[]): number => {
    if (stack.includes(skillId)) return Number.POSITIVE_INFINITY;
    const recipe = byResult.get(skillId);
    if (!recipe) return 0;
    let result = 0;
    for (const input of recipe.inputs) {
      const inputDepth = depth(input, [...stack, skillId]);
      if (!Number.isFinite(inputDepth)) return Number.POSITIVE_INFINITY;
      result = Math.max(result, inputDepth + 1);
    }
    return result;
  };
  for (const recipe of synergies) {
    for (const [skillId, minLevel] of Object.entries(recipe.requiredLevels ?? {})) {
      const required = defs.skills.tryGet(skillId);
      if (!required) {
        errs.push(`synergy '${recipe.id}' requires unknown skill '${skillId}'`);
      } else if (minLevel > required.maxLevel) {
        errs.push(`synergy '${recipe.id}' requires ${skillId} level ${minLevel}, above its cap ${required.maxLevel}`);
      }
    }
    const progression = defs.skills.tryGet(recipe.id);
    if (progression && progression.synergyOnly !== true) {
      errs.push(`synergy '${recipe.id}' result must be marked synergyOnly`);
    }
    if (progression && progression.abilityId !== recipe.resultAbilityId) {
      errs.push(`synergy '${recipe.id}' result ability does not match its progression definition`);
    }
    const recipeDepth = depth(recipe.id, []);
    if (!Number.isFinite(recipeDepth)) {
      errs.push(`synergy '${recipe.id}' contains a cyclic input graph`);
      continue;
    }
    const limit = Math.min(recipe.maxDepth ?? SKILLSET_LIMITS.maxSynergyDepth, SKILLSET_LIMITS.maxSynergyDepth);
    if (recipeDepth > limit) errs.push(`synergy '${recipe.id}' exceeds maxDepth ${limit}`);
  }
  return errs;
}
