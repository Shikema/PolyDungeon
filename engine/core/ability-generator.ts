// Deterministic ability-blueprint expansion.
// A blueprint is authored data; the generator turns it into plain AbilityDef,
// ProjectileDef, SkillProgressionDef and AbilityCatalogDef records. It never reads
// or writes actor-owned runtime state and never touches a World RNG.

import type { AbilityDef } from './definitions.js';
import { validateAbilityDef } from './definitions.js';
import type { ProjectileDef } from './projectile.js';
import { validateProjectileDef } from './projectile.js';
import type { RNG } from './rng.js';
import { createRNG } from './rng.js';
import type {
  SkillPassiveModifiers,
  SkillProgressionDef,
  SkillTriggerDef,
} from './skillset.js';
import { validateSkillProgressionDef } from './skillset.js';
import type { AbilityCatalogDef, AbilityPrerequisiteDef, AbilityRarity } from './ability-pool.js';
import { validateAbilityCatalogDef } from './ability-pool.js';

export interface AbilityBlueprintRoll {
  /** Inclusive integer offset range applied to the authored base value. */
  min: number;
  max: number;
}

export type AbilityBlueprintAbility = Omit<
  AbilityDef,
  'id' | 'projectileId' | 'cooldownMs' | 'autoCast'
> & {
  cooldownMs: number;
  /** Projectile motion is authored separately and receives a deterministic id. */
  projectile?: Omit<ProjectileDef, 'id'>;
};

export interface AbilityBlueprintGrowth {
  /** Added to baseAmount on each subsequent level. */
  amount?: number;
  /** Subtracted from cooldownMs on each subsequent level, clamped at minCooldownMs. */
  cooldownMs?: number;
  /** Subtracted from trigger cooldown on each subsequent level, clamped at zero. */
  triggerCooldownMs?: number;
}

/**
 * Authored recipe for one generated owned ability. Active blueprints may omit
 * `trigger`, in which case targetInRange is used. Passive-only blueprints provide
 * one passive modifier record per level and no ability.
 */
export interface AbilityBlueprint {
  id: string;
  family: string;
  tags: string[];
  tier: number;
  rarity: AbilityRarity;
  weight: number;
  slots: string[];
  maxLevel: number;
  prerequisites?: AbilityPrerequisiteDef[];
  offerable?: boolean;
  ability?: AbilityBlueprintAbility;
  passiveLevels?: SkillPassiveModifiers[];
  trigger?: SkillTriggerDef;
  growth?: AbilityBlueprintGrowth;
  minCooldownMs?: number;
  /** Optional bounded integer rolls make seeds produce variants without random balance drift. */
  rolls?: {
    amount?: AbilityBlueprintRoll;
    cooldownMs?: AbilityBlueprintRoll;
  };
}

export interface GeneratedAbilityRoster {
  abilities: AbilityDef[];
  projectiles: ProjectileDef[];
  skills: SkillProgressionDef[];
  catalog: AbilityCatalogDef[];
}

/**
 * Active abilities in one generated roster must not be renamed copies of the
 * same attack. Passive-only skills do not have an attackType and are excluded.
 */
export function validateAbilityRosterDiversity(roster: GeneratedAbilityRoster): string[] {
  const errs: string[] = [];
  const owners = new Map<string, string>();
  for (const ability of roster.abilities) {
    const attackType = ability.attackType ?? 'instant';
    const previous = owners.get(attackType);
    if (previous) {
      errs.push(`duplicate attack type '${attackType}' for '${previous}' and '${ability.id}'`);
    } else {
      owners.set(attackType, ability.id);
    }
  }
  return errs;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonNegative(value: unknown): value is number {
  return finite(value) && value >= 0;
}

function positiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

function validateRoll(roll: unknown, path: string, errs: string[]): void {
  if (roll === undefined) return;
  if (typeof roll !== 'object' || roll === null || Array.isArray(roll)) {
    errs.push(`${path} must be an inclusive integer range`);
    return;
  }
  const value = roll as Record<string, unknown>;
  if (!Number.isInteger(value.min) || !Number.isInteger(value.max) || (value.min as number) > (value.max as number)) {
    errs.push(`${path} must be an inclusive integer range with min <= max`);
  }
}

/** Validate blueprint structure before any definitions are emitted. */
export function validateAbilityBlueprint(blueprint: unknown): string[] {
  const errs: string[] = [];
  if (typeof blueprint !== 'object' || blueprint === null || Array.isArray(blueprint)) {
    return ['expected object'];
  }
  const b = blueprint as Record<string, unknown>;
  if (typeof b.id !== 'string' || b.id.length === 0) errs.push('id must be a non-empty string');
  if (typeof b.family !== 'string' || b.family.length === 0) errs.push('family must be a non-empty string');
  if (!positiveInteger(b.maxLevel)) errs.push('maxLevel must be a positive integer');
  if (!Array.isArray(b.tags)) errs.push('tags must be an array');
  if (!Array.isArray(b.slots) || b.slots.length === 0) errs.push('slots must be a non-empty array');
  if (!finite(b.weight) || (b.weight as number) <= 0) errs.push('weight must be a finite number > 0');
  if (!positiveInteger(b.tier)) errs.push('tier must be a positive integer');
  if (b.prerequisites !== undefined && !Array.isArray(b.prerequisites)) errs.push('prerequisites must be an array');
  if (b.offerable !== undefined && typeof b.offerable !== 'boolean') errs.push('offerable must be boolean');
  if (b.ability !== undefined && (typeof b.ability !== 'object' || b.ability === null || Array.isArray(b.ability))) {
    errs.push('ability must be an object when present');
  }
  if (b.passiveLevels !== undefined) {
    if (!Array.isArray(b.passiveLevels)) {
      errs.push('passiveLevels must be an array');
    } else if (positiveInteger(b.maxLevel) && b.passiveLevels.length !== b.maxLevel) {
      errs.push('passiveLevels must contain exactly maxLevel entries');
    }
  }
  if (b.ability === undefined && b.passiveLevels === undefined) {
    errs.push('an ability or passiveLevels is required');
  }
  if (b.ability === undefined && b.trigger !== undefined) errs.push('trigger requires an ability');
  if (b.ability === undefined && b.rolls !== undefined) errs.push('rolls require an ability');
  if (b.growth !== undefined) {
    if (typeof b.growth !== 'object' || b.growth === null || Array.isArray(b.growth)) {
      errs.push('growth must be an object');
    } else {
      const growth = b.growth as Record<string, unknown>;
      for (const key of ['amount', 'cooldownMs', 'triggerCooldownMs'] as const) {
        if (growth[key] !== undefined && !nonNegative(growth[key])) {
          errs.push(`growth.${key} must be a finite number >= 0`);
        }
      }
    }
  }
  if (b.minCooldownMs !== undefined && !nonNegative(b.minCooldownMs)) {
    errs.push('minCooldownMs must be a finite number >= 0');
  }
  if (b.rolls !== undefined) {
    if (typeof b.rolls !== 'object' || b.rolls === null || Array.isArray(b.rolls)) {
      errs.push('rolls must be an object');
    } else {
      const rolls = b.rolls as Record<string, unknown>;
      validateRoll(rolls.amount as AbilityBlueprintRoll | undefined, 'rolls.amount', errs);
      validateRoll(rolls.cooldownMs as AbilityBlueprintRoll | undefined, 'rolls.cooldownMs', errs);
    }
  }
  const ability = b.ability as AbilityBlueprintAbility | undefined;
  if (ability) {
    if (ability.attackType === 'projectile' && !ability.projectile) {
      errs.push("projectile abilities require ability.projectile");
    }
    if (ability.attackType !== 'projectile' && ability.projectile) {
      errs.push("ability.projectile requires attackType 'projectile'");
    }
  }
  return errs;
}

function assertValid(path: string, errors: string[]): void {
  if (errors.length > 0) throw new Error(`${path}: ${errors.join('; ')}`);
}

function rollInteger(rng: RNG, roll: AbilityBlueprintRoll | undefined): number {
  if (!roll) return 0;
  return roll.min + rng.int(roll.max - roll.min + 1);
}

function generateBlueprint(blueprint: AbilityBlueprint, rng: RNG): GeneratedAbilityRoster {
  assertValid(`blueprint '${blueprint.id}'`, validateAbilityBlueprint(blueprint));
  const source = blueprint.ability ? cloneJson(blueprint.ability) : undefined;
  const abilityTemplate = source ? { ...source } : undefined;
  const projectileTemplate = abilityTemplate?.projectile;
  if (abilityTemplate) delete abilityTemplate.projectile;
  const amountDelta = source ? rollInteger(rng, blueprint.rolls?.amount) : 0;
  const cooldownDelta = source ? rollInteger(rng, blueprint.rolls?.cooldownMs) : 0;
  const baseAmount = source ? source.baseAmount + amountDelta : 0;
  const baseCooldown = source ? source.cooldownMs + cooldownDelta : 0;
  const growth = blueprint.growth ?? {};
  const minCooldownMs = blueprint.minCooldownMs ?? 0;
  const levelCount = blueprint.maxLevel;
  const passiveLevels = blueprint.passiveLevels ? cloneJson(blueprint.passiveLevels) : undefined;
  const trigger = source
    ? cloneJson(blueprint.trigger ?? { when: 'targetInRange' as const, cooldownMs: baseCooldown })
    : undefined;
  if (trigger && blueprint.trigger?.cooldownMs !== undefined) {
    trigger.cooldownMs = Math.max(0, blueprint.trigger.cooldownMs + cooldownDelta);
  }

  const levels: SkillProgressionDef['levels'] = [];
  for (let index = 0; index < levelCount; index++) {
    const passive = passiveLevels?.[index] ? cloneJson(passiveLevels[index]) : undefined;
    const ability = source
      ? {
          baseAmount: baseAmount + index * (growth.amount ?? 0),
          cooldownMs: Math.max(minCooldownMs, baseCooldown - index * (growth.cooldownMs ?? 0)),
          ...(source.range !== undefined ? { range: source.range } : {}),
          ...(source.areaRadius !== undefined ? { areaRadius: source.areaRadius } : {}),
        }
      : undefined;
    const levelTrigger = trigger
      ? {
          ...trigger,
          ...(trigger.cooldownMs !== undefined
            ? { cooldownMs: Math.max(0, trigger.cooldownMs - index * (growth.triggerCooldownMs ?? 0)) }
            : {}),
        }
      : undefined;
    levels.push({
      level: index + 1,
      ...(passive ? { passive } : {}),
      ...(ability ? { ability } : {}),
      ...(levelTrigger ? { trigger: levelTrigger } : {}),
    });
  }

  const firstAbility = levels[0].ability;
  const ability: AbilityDef | undefined = source && abilityTemplate
    ? {
        ...abilityTemplate,
        id: blueprint.id,
        baseAmount: firstAbility?.baseAmount ?? baseAmount,
        cooldownMs: firstAbility?.cooldownMs ?? baseCooldown,
        ...(projectileTemplate ? { projectileId: `${blueprint.id}_projectile` } : {}),
      }
    : undefined;
  const projectile: ProjectileDef | undefined = projectileTemplate
    ? { ...projectileTemplate, id: `${blueprint.id}_projectile` }
    : undefined;
  const skill: SkillProgressionDef = {
    id: blueprint.id,
    ...(ability ? { abilityId: blueprint.id } : {}),
    maxLevel: levelCount,
    levels,
  };
  const catalog: AbilityCatalogDef = {
    id: blueprint.id,
    skillId: blueprint.id,
    family: blueprint.family,
    tags: [...blueprint.tags],
    tier: blueprint.tier,
    rarity: blueprint.rarity,
    weight: blueprint.weight,
    slots: [...blueprint.slots],
    maxLevel: levelCount,
    prerequisites: cloneJson(blueprint.prerequisites ?? []),
    ...(blueprint.offerable !== undefined ? { offerable: blueprint.offerable } : {}),
  };

  if (ability) assertValid(`ability '${blueprint.id}'`, validateAbilityDef(ability));
  if (projectile) assertValid(`projectile '${projectile.id}'`, validateProjectileDef(projectile));
  assertValid(`skill '${blueprint.id}'`, validateSkillProgressionDef(skill));
  assertValid(`catalog '${blueprint.id}'`, validateAbilityCatalogDef(catalog));
  return {
    abilities: ability ? [ability] : [],
    projectiles: projectile ? [projectile] : [],
    skills: [skill],
    catalog: [catalog],
  };
}

/**
 * Expand blueprints in stable id order using a caller-owned generation RNG.
 * The RNG is advanced only for generation; it is not the World or offer RNG.
 */
export function generateAbilityRosterWithRNG(
  blueprints: readonly AbilityBlueprint[],
  rng: RNG,
): GeneratedAbilityRoster {
  for (const blueprint of blueprints) {
    const id = typeof blueprint?.id === 'string' ? blueprint.id : '<unknown>';
    assertValid(`blueprint '${id}'`, validateAbilityBlueprint(blueprint));
  }
  const sorted = [...blueprints].sort((a, b) => compareIds(a.id, b.id));
  const ids = new Set<string>();
  for (const blueprint of sorted) {
    if (ids.has(blueprint.id)) throw new Error(`duplicate ability blueprint id '${blueprint.id}'`);
    ids.add(blueprint.id);
  }
  const roster: GeneratedAbilityRoster = { abilities: [], projectiles: [], skills: [], catalog: [] };
  for (const blueprint of sorted) {
    const generated = generateBlueprint(blueprint, rng);
    roster.abilities.push(...generated.abilities);
    roster.projectiles.push(...generated.projectiles);
    roster.skills.push(...generated.skills);
    roster.catalog.push(...generated.catalog);
  }
  assertValid('ability roster diversity', validateAbilityRosterDiversity(roster));
  return roster;
}

/** Expand blueprints with an isolated seeded RNG, suitable for reproducible content proposals. */
export function generateAbilityRoster(
  blueprints: readonly AbilityBlueprint[],
  seed: number,
): GeneratedAbilityRoster {
  if (!Number.isFinite(seed)) throw new Error('ability generation seed must be finite');
  return generateAbilityRosterWithRNG(blueprints, createRNG(seed));
}
