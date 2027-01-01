// Immutable ability catalog metadata and deterministic, weighted offer selection.
// Catalog entries describe *what may be offered* and reference the existing
// SkillProgressionDef for effects. They never contain or modify live owned-skill state.

import type { Actor } from '../sim/actor.js';
import type { DefinitionSet } from './definitions.js';
import type { RNG } from './rng.js';
import {
  SKILLSET_LIMITS,
  type SkillLevelDef,
  type SkillProgressionDef,
} from './skillset.js';

export const ABILITY_RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary'] as const;
export type AbilityRarity = (typeof ABILITY_RARITIES)[number];

export const ABILITY_POOL_DEFAULT_OFFER_COUNT = 3;

/** An ownership gate for an offer. All prerequisites must be satisfied. */
export interface AbilityPrerequisiteDef {
  skillId: string;
  minLevel: number;
}

/**
 * Immutable offer-catalog metadata. `skillId` points at the immutable progression
 * and its level effects; `maxLevel` is the highest level this catalog may offer.
 * The progression's own maxLevel remains the runtime acquisition cap. A catalog cap
 * may be lower to restrict offers without changing existing explicit acquisition.
 *
 * `slots` are logical offer labels (for example passive/automatic), not new input
 * controls or a new runtime capacity system. `offerable: false` reserves an entry
 * for an explicit authored event instead of including it in ordinary offers.
 */
export interface AbilityCatalogDef {
  id: string;
  skillId: string;
  family: string;
  tags: string[];
  tier: number;
  rarity: AbilityRarity;
  /** Relative selection weight; rarity does not implicitly change this value. */
  weight: number;
  slots: string[];
  maxLevel: number;
  prerequisites: AbilityPrerequisiteDef[];
  offerable?: boolean;
}

/** A plain-data offer snapshot. Acquiring it remains an explicit caller action. */
export interface AbilityOffer {
  catalogId: string;
  skillId: string;
  /** The next level that acquireSkill would grant for this offer. */
  level: number;
  family: string;
  tags: string[];
  tier: number;
  rarity: AbilityRarity;
  slots: string[];
  /** Folded immutable effect data for the offered level. */
  effect: SkillLevelDef;
}

export interface AbilityOfferOptions {
  /** Default 3; zero is allowed for an explicitly empty request. */
  count?: number;
  minTier?: number;
  maxTier?: number;
  /** Restrict offers to entries containing this logical slot label. */
  slot?: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function positiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

function validateStringArray(
  value: unknown,
  path: string,
  errs: string[],
  requireNonEmpty: boolean,
): void {
  if (!Array.isArray(value)) {
    errs.push(`${path} must be an array`);
    return;
  }
  if (requireNonEmpty && value.length === 0) errs.push(`${path} must not be empty`);
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    if (!nonEmptyString(entry)) {
      errs.push(`${path}[${index}] must be a non-empty string`);
      return;
    }
    if (seen.has(entry)) errs.push(`${path} contains duplicate '${entry}'`);
    seen.add(entry);
  });
}

export function validateAbilityPrerequisiteDef(def: unknown, path = 'prerequisite'): string[] {
  const errs: string[] = [];
  const d = record(def);
  if (!d) return [`${path} must be an object`];
  if (!nonEmptyString(d.skillId)) errs.push(`${path}.skillId must be a non-empty string`);
  if (!positiveInteger(d.minLevel)) errs.push(`${path}.minLevel must be a positive integer`);
  return errs;
}

export function validateAbilityCatalogDef(def: unknown): string[] {
  const errs: string[] = [];
  const d = record(def);
  if (!d) return ['expected object'];
  if (!nonEmptyString(d.id)) errs.push('id must be a non-empty string');
  if (!nonEmptyString(d.skillId)) errs.push('skillId must be a non-empty string');
  if (!nonEmptyString(d.family)) errs.push('family must be a non-empty string');
  validateStringArray(d.tags, 'tags', errs, false);
  if (!positiveInteger(d.tier)) errs.push('tier must be a positive integer');
  if (typeof d.rarity !== 'string' || !ABILITY_RARITIES.includes(d.rarity as AbilityRarity)) {
    errs.push(`rarity must be one of ${ABILITY_RARITIES.join(', ')}`);
  }
  if (typeof d.weight !== 'number' || !Number.isFinite(d.weight) || d.weight <= 0) {
    errs.push('weight must be a finite number > 0');
  }
  validateStringArray(d.slots, 'slots', errs, true);
  if (!positiveInteger(d.maxLevel)) errs.push('maxLevel must be a positive integer');
  if (d.offerable !== undefined && typeof d.offerable !== 'boolean') {
    errs.push('offerable must be boolean when present');
  }
  if (!Array.isArray(d.prerequisites)) {
    errs.push('prerequisites must be an array');
  } else {
    const seen = new Set<string>();
    d.prerequisites.forEach((raw, index) => {
      const path = `prerequisites[${index}]`;
      errs.push(...validateAbilityPrerequisiteDef(raw, path));
      const prerequisite = record(raw);
      if (prerequisite && nonEmptyString(prerequisite.skillId)) {
        if (seen.has(prerequisite.skillId)) errs.push(`${path}.skillId duplicates '${prerequisite.skillId}'`);
        seen.add(prerequisite.skillId);
      }
    });
  }
  return errs;
}

/**
 * Validate catalog-to-progression references and authored caps. Catalog entries
 * are allowed to be non-offerable, but a synergy-only result must explicitly use
 * that flag so it cannot accidentally enter the ordinary acquisition pool.
 */
export function validateAbilityCatalogGraph(
  defs: Pick<DefinitionSet, 'skills' | 'abilityCatalog'>,
): string[] {
  const errs: string[] = [];
  const seenSkills = new Set<string>();
  for (const entry of defs.abilityCatalog.all()) {
    if (seenSkills.has(entry.skillId)) {
      errs.push(`ability catalog contains multiple entries for skill '${entry.skillId}'`);
    }
    seenSkills.add(entry.skillId);
    const progression: SkillProgressionDef | undefined = defs.skills.tryGet(entry.skillId);
    if (!progression) {
      errs.push(`ability catalog '${entry.id}' references missing skill '${entry.skillId}'`);
    } else {
      if (entry.maxLevel > progression.maxLevel) {
        errs.push(`ability catalog '${entry.id}' maxLevel ${entry.maxLevel} exceeds skill cap ${progression.maxLevel}`);
      }
      if (progression.synergyOnly === true && entry.offerable !== false) {
        errs.push(`ability catalog '${entry.id}' must mark synergy-only skill '${entry.skillId}' offerable: false`);
      }
    }
    const prerequisiteIds = new Set<string>();
    for (const prerequisite of entry.prerequisites) {
      if (prerequisiteIds.has(prerequisite.skillId)) {
        errs.push(`ability catalog '${entry.id}' has duplicate prerequisite '${prerequisite.skillId}'`);
      }
      prerequisiteIds.add(prerequisite.skillId);
      const required = defs.skills.tryGet(prerequisite.skillId);
      if (!required) {
        errs.push(`ability catalog '${entry.id}' requires unknown skill '${prerequisite.skillId}'`);
      } else if (prerequisite.minLevel > required.maxLevel) {
        errs.push(`ability catalog '${entry.id}' requires ${prerequisite.skillId} level ${prerequisite.minLevel}, above its cap ${required.maxLevel}`);
      }
    }
  }
  return errs;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeOptions(options: AbilityOfferOptions): Required<AbilityOfferOptions> {
  const count = options.count ?? ABILITY_POOL_DEFAULT_OFFER_COUNT;
  if (!Number.isInteger(count) || count < 0) throw new RangeError('offer count must be a non-negative integer');
  const minTier = options.minTier;
  const maxTier = options.maxTier;
  if (minTier !== undefined && !positiveInteger(minTier)) throw new RangeError('minTier must be a positive integer');
  if (maxTier !== undefined && !positiveInteger(maxTier)) throw new RangeError('maxTier must be a positive integer');
  if (minTier !== undefined && maxTier !== undefined && minTier > maxTier) {
    throw new RangeError('minTier cannot exceed maxTier');
  }
  if (options.slot !== undefined && !nonEmptyString(options.slot)) {
    throw new RangeError('slot must be a non-empty string when present');
  }
  return {
    count,
    minTier: minTier ?? Number.MIN_SAFE_INTEGER,
    maxTier: maxTier ?? Number.MAX_SAFE_INTEGER,
    slot: options.slot ?? '',
  };
}

function ownedLevel(skills: Record<string, { level: number }>, skillId: string): number | undefined {
  const state = skills[skillId];
  if (!state) return 0;
  if (!Number.isInteger(state.level) || state.level < 1) return undefined;
  return state.level;
}

/**
 * Return eligible catalog entries in stable id order. This is a read-only query:
 * it neither grants skills nor consumes RNG. The existing global owned-skill cap
 * is respected for new skills, while upgrades remain eligible at that cap.
 */
export function eligibleAbilityCatalogEntries(
  defs: Pick<DefinitionSet, 'skills' | 'abilityCatalog'>,
  actor: Actor,
  options: AbilityOfferOptions = {},
): AbilityCatalogDef[] {
  const normalized = normalizeOptions(options);
  const skills = actor.components.skillset?.skills ?? {};
  const ownedCount = Object.keys(skills).length;
  return defs.abilityCatalog.all()
    .filter((entry) => {
      if (entry.offerable === false) return false;
      if (entry.tier < normalized.minTier || entry.tier > normalized.maxTier) return false;
      if (normalized.slot && !entry.slots.includes(normalized.slot)) return false;
      const progression = defs.skills.tryGet(entry.skillId);
      if (!progression || progression.synergyOnly === true) return false;
      const currentLevel = ownedLevel(skills, entry.skillId);
      if (currentLevel === undefined) return false;
      const cap = Math.min(entry.maxLevel, progression.maxLevel);
      if (currentLevel >= cap) return false;
      if (currentLevel === 0 && ownedCount >= SKILLSET_LIMITS.maxOwnedSkills) return false;
      return entry.prerequisites.every((prerequisite) =>
        (ownedLevel(skills, prerequisite.skillId) ?? 0) >= prerequisite.minLevel);
    })
    .sort((a, b) => compareIds(a.id, b.id) || compareIds(a.skillId, b.skillId));
}

function copyLevel(level: SkillLevelDef): SkillLevelDef {
  return {
    level: level.level,
    ...(level.passive ? { passive: { ...level.passive } } : {}),
    ...(level.ability ? { ability: { ...level.ability } } : {}),
    ...(level.trigger ? { trigger: { ...level.trigger } } : {}),
  };
}

function offerFor(
  entry: AbilityCatalogDef,
  progression: SkillProgressionDef,
  level: number,
): AbilityOffer | undefined {
  const effect = progression.levels[level - 1];
  if (!effect) return undefined;
  return {
    catalogId: entry.id,
    skillId: entry.skillId,
    level,
    family: entry.family,
    tags: [...entry.tags],
    tier: entry.tier,
    rarity: entry.rarity,
    slots: [...entry.slots],
    effect: copyLevel(effect),
  };
}

/**
 * Select up to `count` unique offers by weighted sampling without replacement.
 * The caller supplies a separate RNG (usually createRNG(seed)); World/layout RNG
 * is never read or advanced. Stable id ordering makes registration order irrelevant.
 * Fewer than three are returned when fewer than three entries are eligible.
 */
export function generateAbilityOffers(
  defs: Pick<DefinitionSet, 'skills' | 'abilityCatalog'>,
  actor: Actor,
  rng: RNG,
  options: AbilityOfferOptions = {},
): AbilityOffer[] {
  const normalized = normalizeOptions(options);
  if (normalized.count === 0) return [];
  let remaining = eligibleAbilityCatalogEntries(defs, actor, options);
  const offers: AbilityOffer[] = [];
  while (offers.length < normalized.count && remaining.length > 0) {
    const totalWeight = remaining.reduce((sum, entry) => sum + entry.weight, 0);
    if (!Number.isFinite(totalWeight) || totalWeight <= 0) break;
    const roll = rng.next() * totalWeight;
    let cumulative = 0;
    let selectedIndex = remaining.length - 1;
    for (let index = 0; index < remaining.length; index++) {
      cumulative += remaining[index].weight;
      if (roll < cumulative) {
        selectedIndex = index;
        break;
      }
    }
    const [entry] = remaining.splice(selectedIndex, 1);
    // Defensive dedupe also keeps hand-built, unvalidated registries from emitting
    // two offers for the same owned skill.
    remaining = remaining.filter((candidate) => candidate.skillId !== entry.skillId);
    const progression = defs.skills.tryGet(entry.skillId);
    if (!progression) continue;
    const currentLevel = ownedLevel(actor.components.skillset?.skills ?? {}, entry.skillId) ?? 0;
    const offer = offerFor(entry, progression, currentLevel + 1);
    if (offer) offers.push(offer);
  }
  return offers;
}
