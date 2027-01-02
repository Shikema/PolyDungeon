// engine/core/definitions.ts
// Data-driven DEFINITIONS (never live state). Registries hold these; validators check
// shape and cross-references. Content (enemies, bosses, abilities) is added later as data
// that references these ids.

import type { ActorKind, AttackType, DamageType, Element, PhaseId, StatusKind, Team } from './types.js';
import { isAttackType, isDamageType, isElement, PHASE_ORDER } from './types.js';
import type { ProjectileDef } from './projectile.js';
import { validateProjectileDef } from './projectile.js';
import type { EnemyAssemblyDef } from './assembly.js';
import { validateEnemyAssemblyDef } from './assembly.js';
import type { SkeletonDef } from './skeleton.js';
import { validateSkeletonDef } from './skeleton.js';
import type { LocomotionDef } from './locomotion.js';
import { validateLocomotionDef } from './locomotion.js';
import type { SkillProgressionDef, SkillSynergyDef } from './skillset.js';
import { validateSkillProgressionDef, validateSkillSynergyDef, validateSkillSynergyGraph } from './skillset.js';
import type { AbilityCatalogDef } from './ability-pool.js';
import { validateAbilityCatalogDef, validateAbilityCatalogGraph } from './ability-pool.js';
import { Registry } from './registry.js';
import type { HeroAbilityDefinition, HeroActorDef, HeroBaseKitDefinition, HeroKitDefinition } from './hero_abilities.js';
import { validateHeroAbilityDefinitions, validateHeroBaseKitDefinitions, validateHeroKitDefinitions } from './hero_abilities.js';

// ---------------------------------------------------------------------------
// Status definitions
// ---------------------------------------------------------------------------

export interface StatusTickDef {
  everyMs: number; // > 0
  amount: number; // >= 0
  damageType: DamageType;
}

/**
 * Numeric modifiers carried by a status while it is active. Modifiers apply ONCE per
 * active status (not per stack — stacks only affect DoT scaling and caps) and multiply
 * together across different active statuses. All values are data; no live balance here.
 */
export interface StatusModifiers {
  /** Multiplies movement speed. 0 = cannot move (stun). */
  speedMult?: number;
  /** Multiplies incoming damage to the carrier. 1.25 = +25% vulnerability. */
  damageTakenMult?: number;
  /** Multiplies outgoing damage from the carrier. 0.8 = -20% weakness. */
  damageDealtMult?: number;
}

export interface StatusReactionDef {
  /** Another active status required on the same target. */
  withStatusId: string;
  /** Statuses consumed by the reaction. Omitted means both statuses remain. */
  removeStatusIds?: string[];
  /** Additional explicit statuses applied by the reaction. */
  applyStatusIds?: string[];
  /** Optional reaction hit through the ordinary damage pipeline. */
  damage?: {
    amount: number;
    damageType: DamageType;
    element?: Element;
  };
  /** Restrict the combo to two different enemy actors of one subclass. */
  sameSubclassOnly?: boolean;
  /** Require the two status sources to be different actors. */
  differentSourceOnly?: boolean;
}

export interface StatusDef {
  id: string;
  kind: StatusKind;
  durationMs: number; // > 0
  /** Present = periodic damage. DoT ticks flow through the dotTick event path. */
  tick?: StatusTickDef;
  /** undefined = uncapped. Stacking DoT content must choose an explicit authored cap. */
  maxStacks?: number;
  /**
   * Optional stack policy. `refresh` keeps one stack and renews the duration;
   * `stack` (the default) preserves the existing stacking behavior.
   */
  stacking?: 'refresh' | 'stack';
  /**
   * Optional faction restriction for explicit status application. The source must
   * be an actor present in the world (including a summon); opposing targets the
   * other team, allied targets the source's own team. Other statuses are source-agnostic.
   */
  factionTarget?: 'opposing' | 'allied';
  /** Optional stat modifiers active while the status lasts. */
  modifiers?: StatusModifiers;
  /**
   * If true, modifiers scale linearly with stacks: value' = 1 + (value - 1) * stacks.
   * (e.g. slow 0.85: 1 stack → 0.85, 2 → 0.70). Default: modifier applies once.
   */
  perStack?: boolean;
  /**
   * Freeze-into-stun threshold: when the stack count reaches this number the buildup
   * is CONSUMED (stacks reset) and `freezeStatusId` is applied — a full stun. Absent =
   * the status never freezes.
   */
  stunAtStacks?: number;
  /**
   * Status applied when `stunAtStacks` is reached (usually a stun with speedMult 0).
   * Required when stunAtStacks is set.
   */
  freezeStatusId?: string;
  /** Data-driven combos between statuses applied by different ability sources. */
  reactions?: StatusReactionDef[];
  /** Optional explicit immunity for boss actors (used by authored control abilities). */
  bossImmune?: boolean;
  /** Optional pursuit taunt: the source becomes the preferred player target. */
  taunt?: boolean;
}

export function validateStatusDef(def: unknown): string[] {
  const errs: string[] = [];
  if (typeof def !== 'object' || def === null) return ['expected object'];
  const d = def as Record<string, unknown>;
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  if (typeof d.kind !== 'string' || d.kind.length === 0) errs.push('kind must be a non-empty string');
  if (typeof d.durationMs !== 'number' || !(d.durationMs > 0)) errs.push('durationMs must be > 0');
  if (d.maxStacks !== undefined) {
    if (typeof d.maxStacks !== 'number' || !Number.isInteger(d.maxStacks) || d.maxStacks < 1) {
      errs.push('maxStacks must be a positive integer when present');
    }
  }
  if (d.stacking !== undefined && d.stacking !== 'refresh' && d.stacking !== 'stack') {
    errs.push("stacking must be 'refresh' or 'stack' when present");
  }
  if (d.factionTarget !== undefined && d.factionTarget !== 'opposing' && d.factionTarget !== 'allied') {
    errs.push("factionTarget must be 'opposing' or 'allied' when present");
  }
  if (d.perStack !== undefined && typeof d.perStack !== 'boolean') {
    errs.push('perStack must be boolean when present');
  }
  if (d.stunAtStacks !== undefined) {
    if (typeof d.stunAtStacks !== 'number' || !Number.isInteger(d.stunAtStacks) || d.stunAtStacks < 1) {
      errs.push('stunAtStacks must be a positive integer when present');
    }
  }
  if (d.freezeStatusId !== undefined && (typeof d.freezeStatusId !== 'string' || d.freezeStatusId.length === 0)) {
    errs.push('freezeStatusId must be a non-empty string when present');
  }
  if (d.bossImmune !== undefined && typeof d.bossImmune !== 'boolean') {
    errs.push('bossImmune must be boolean when present');
  }
  if (d.taunt !== undefined && typeof d.taunt !== 'boolean') {
    errs.push('taunt must be boolean when present');
  }
  if (d.stunAtStacks !== undefined && d.freezeStatusId === undefined) {
    errs.push('freezeStatusId is required when stunAtStacks is set');
  }
  if (d.freezeStatusId !== undefined && d.stunAtStacks === undefined) {
    errs.push('freezeStatusId requires stunAtStacks');
  }
  if (d.reactions !== undefined) {
    if (!Array.isArray(d.reactions)) errs.push('reactions must be an array');
    else {
      d.reactions.forEach((value, index) => {
        const path = `reactions[${index}]`;
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          errs.push(`${path} must be an object`);
          return;
        }
        const reaction = value as Record<string, unknown>;
        if (typeof reaction.withStatusId !== 'string' || reaction.withStatusId.length === 0) {
          errs.push(`${path}.withStatusId must be a non-empty string`);
        }
        for (const key of ['removeStatusIds', 'applyStatusIds'] as const) {
          const ids = reaction[key];
          if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || id.length === 0))) {
            errs.push(`${path}.${key} must be an array of non-empty strings`);
          }
        }
        for (const key of ['sameSubclassOnly', 'differentSourceOnly'] as const) {
          if (reaction[key] !== undefined && typeof reaction[key] !== 'boolean') errs.push(`${path}.${key} must be boolean`);
        }
        if (reaction.damage !== undefined) {
          const damage = reaction.damage as Record<string, unknown>;
          if (typeof damage !== 'object' || damage === null || Array.isArray(damage)) {
            errs.push(`${path}.damage must be an object`);
          } else {
            if (typeof damage.amount !== 'number' || !Number.isFinite(damage.amount) || (damage.amount as number) < 0) {
              errs.push(`${path}.damage.amount must be a finite number >= 0`);
            }
            if (typeof damage.damageType !== 'string' || !isDamageType(damage.damageType)) {
              errs.push(`${path}.damage.damageType is invalid`);
            }
            if (damage.element !== undefined && (typeof damage.element !== 'string' || !isElement(damage.element))) {
              errs.push(`${path}.damage.element is invalid`);
            }
          }
        }
      });
    }
  }
  if (d.modifiers !== undefined) {
    const m = d.modifiers as Record<string, unknown>;
    if (typeof m !== 'object' || m === null) {
      errs.push('modifiers must be an object');
    } else {
      if (m.speedMult !== undefined && (typeof m.speedMult !== 'number' || !Number.isFinite(m.speedMult) || m.speedMult < 0)) {
        errs.push('modifiers.speedMult must be a finite number >= 0');
      }
      if (m.damageTakenMult !== undefined && (typeof m.damageTakenMult !== 'number' || !Number.isFinite(m.damageTakenMult) || m.damageTakenMult <= 0)) {
        errs.push('modifiers.damageTakenMult must be a finite number > 0');
      }
      if (m.damageDealtMult !== undefined && (typeof m.damageDealtMult !== 'number' || !Number.isFinite(m.damageDealtMult) || m.damageDealtMult <= 0)) {
        errs.push('modifiers.damageDealtMult must be a finite number > 0');
      }
    }
  }
  if (d.tick !== undefined) {
    const t = d.tick as Record<string, unknown>;
    if (typeof t !== 'object' || t === null) {
      errs.push('tick must be an object');
    } else {
      if (typeof t.everyMs !== 'number' || !(t.everyMs > 0)) errs.push('tick.everyMs must be > 0');
      if (typeof t.amount !== 'number' || !(t.amount >= 0)) errs.push('tick.amount must be >= 0');
      if (typeof t.damageType !== 'string' || !isDamageType(t.damageType)) {
        errs.push(`tick.damageType must be a DamageType, got ${String(t.damageType)}`);
      }
    }
  }
  return errs;
}

// ---------------------------------------------------------------------------
// Ability definitions
// ---------------------------------------------------------------------------

/** How the ability runtime chooses its primary target. */
export type AbilityTargetMode = 'self' | 'nearestEnemy' | 'nearest' | 'point';

/** Data-only persistent hero passive rule. It never creates an activation button. */
export type HeroPassiveRule =
  | { kind: 'lowHpDamage'; maxBonus: number }
  | { kind: 'stationaryDamageReduction'; maxReduction: number }
  | {
      kind: 'thirdHitHolyProc';
      every: number;
      amount: number;
      selfStatusId: string;
      maxProcs?: number;
    }
  | {
      kind: 'distanceProjectileDamage';
      startDistance: number;
      fullBonusDistance: number;
      maxBonus: number;
    };

export interface AbilityDef {
  id: string;
  damageType: DamageType;
  element?: Element;
  baseAmount: number;
  cooldownMs?: number;
  /** Allow passive/automatic activation (for example, the game loop's auto-cast).
   * Default false; this is a data flag, not a UI control. */
  autoCast?: boolean;
  /**
   * Effect delivery type. Absent preserves the original instant direct-event behavior;
   * `melee` is explicit close-range data and `projectile` resolves on swept hits.
   */
  attackType?: AttackType;
  /** Required only for attackType: 'projectile'; references DefinitionSet.projectiles. */
  projectileId?: string;
  /** Cast duration before the effect resolves. Zero resolves on the activation step. */
  castTimeMs?: number;
  /** Maximum caster-to-primary-target distance. Absent means unlimited range. */
  range?: number;
  /** Optional radius around the primary target/point; zero means a single target. */
  areaRadius?: number;
  /** Area origin: target/point (default) or the caster for self-centred vortices. */
  areaOrigin?: 'target' | 'caster';
  /** Optional front-arc filter for an area melee attack, in degrees (0 < arc <= 360). */
  arcDeg?: number;
  /** Number of direct hits against each surviving target; defaults to one. */
  hits?: number;
  /** Optional forced displacement away from the caster after a successful direct hit. */
  knockback?: KnockbackSpec;
  /** Optional forced displacement toward the caster after a successful hit. */
  pull?: PullSpec;
  /** Target selection rule. Defaults to nearestEnemy for backwards compatibility. */
  targeting?: AbilityTargetMode;
  /**
   * Optional independent support target. `nearestAlly` lets healing, cleanse and
   * selfStatusIds benefit the most needy living ally instead of always the caster.
   * The offensive primary target and all existing self-support defaults are unchanged.
   */
  supportTargeting?: 'self' | 'nearestAlly';
  /** Optional line-of-sight check against world obstacles. Default: false. */
  requireLineOfSight?: boolean;
  /** Renderer/animation identifier; gameplay never depends on a mesh or animation. */
  animationId?: string;
  /**
   * Execution is EXPLICIT and separate from ordinary damage — it is never an automatic
   * property of a damage type or of a hit. Absent = false. Generic ability activation
   * rejects execution abilities: they require an explicit ExecuteEvent context.
   */
  isExecution?: boolean;
  /**
   * Status application is EXPLICIT. Element metadata never silently applies a status;
   * only ids listed here (resolved via the status registry) may be applied.
   */
  appliesStatusIds?: string[];
  /** Explicit buffs applied to the caster after a successful cast. */
  selfStatusIds?: string[];
  /** Explicit debuffs removed from the caster after a successful cast. */
  cleanseStatusIds?: string[];
  /** Explicit statuses consumed from each surviving target (for example, curse consumption). */
  removeStatusIds?: string[];
  /** Bounded healing to the caster; healing is a combat event, not a hidden mutation. */
  healAmount?: number;
  /** Optional HP cost paid by the caster when this ability resolves. */
  selfDamageFraction?: number;
  /** Summons created at the cast's target point through the ordinary summon pipeline. */
  summon?: SummonSpec[];
  /**
   * Maximum number of living summons owned by the caster for THIS ability.
   * Absent means unlimited; zero explicitly disables summons. The limit is per
   * owner and per ability, not a global encounter budget and not a boss default.
   */
  summonCap?: number;
  /** Optional buffs applied to actors created by `summon`. */
  summonStatusIds?: string[];
  /**
   * Optional deterministic hero rotation. When `rotationVariants` is present its
   * entries correspond to fire, ice, lightning and void, in that order. The base
   * ability id remains the ownership/cooldown/access identity; only its combat
   * payload changes. An advance-only rotation (for example a fixed four-wave
   * ultimate) may omit the variant list.
   */
  rotation?: 'four-elements';
  rotationVariants?: readonly string[];
  /**
   * Optional fixed sequence of direct-hit ability definitions. Each referenced
   * definition is resolved through the same combat-event pipeline, in array order.
   * This is content data, not a player input sequence or a new control.
   */
  directSequence?: readonly string[];
  /** Persistent hero passive data; bindings remain non-activatable passives. */
  heroPassive?: HeroPassiveRule;
  /** A projectile returns along its captured line after reaching the target. */
  returningProjectile?: { speedMult?: number };
  /** Optional per-encounter healing budget, measured in actual HP restored. */
  healingCap?: number;
  /** Optional serializable once-per-encounter activation guard, independent of cooldown. */
  oncePerEncounter?: boolean;
  /** Cleanse every active debuff, rather than only an explicit id allow-list. */
  cleanseDebuffs?: boolean;
  /** Cleanse active movement-blocking statuses (full speed multiplier zero). */
  cleanseMovementBlock?: boolean;
}

const ABILITY_TARGET_MODES: readonly AbilityTargetMode[] = ['self', 'nearestEnemy', 'nearest', 'point'];

/** A summon cap is an explicit, serializable integer. Absence is unlimited. */
function validateSummonCap(value: unknown, path: string): string[] {
  if (value === undefined) return [];
  return Number.isSafeInteger(value) && (value as number) >= 0
    ? []
    : [`${path} must be a non-negative integer when present`];
}

export function validateAbilityDef(def: unknown): string[] {
  const errs: string[] = [];
  if (typeof def !== 'object' || def === null) return ['expected object'];
  const d = def as Record<string, unknown>;
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  if (typeof d.damageType !== 'string' || !isDamageType(d.damageType)) {
    errs.push(`damageType must be a DamageType, got ${String(d.damageType)}`);
  }
  if (d.element !== undefined && (typeof d.element !== 'string' || !isElement(d.element))) {
    errs.push(`element must be an Element, got ${String(d.element)}`);
  }
  if (typeof d.baseAmount !== 'number' || !Number.isFinite(d.baseAmount) || d.baseAmount < 0) {
    errs.push('baseAmount must be a finite number >= 0');
  }
  if (d.cooldownMs !== undefined && (typeof d.cooldownMs !== 'number' || !Number.isFinite(d.cooldownMs) || d.cooldownMs < 0)) {
    errs.push('cooldownMs must be >= 0 when present');
  }
  if (d.autoCast !== undefined && typeof d.autoCast !== 'boolean') {
    errs.push('autoCast must be boolean when present');
  }
  if (d.attackType !== undefined && (typeof d.attackType !== 'string' || !isAttackType(d.attackType))) {
    errs.push(`attackType must be one of instant, melee, projectile when present`);
  }
  if (d.projectileId !== undefined && (typeof d.projectileId !== 'string' || d.projectileId.length === 0)) {
    errs.push('projectileId must be a non-empty string when present');
  }
  const attackType = d.attackType as AttackType | undefined;
  if (attackType === 'projectile') {
    if (typeof d.projectileId !== 'string' || d.projectileId.length === 0) {
      errs.push("attackType 'projectile' requires projectileId");
    }
    if (d.targeting === 'self' || d.targeting === 'point') {
      errs.push("projectile abilities require actor targeting, not self/point");
    }
    if (typeof d.areaRadius === 'number' && d.areaRadius > 0) {
      errs.push('projectile abilities use swept hits, not areaRadius');
    }
  } else if (d.projectileId !== undefined) {
    errs.push("projectileId requires attackType 'projectile'");
  }
  if (d.castTimeMs !== undefined && (typeof d.castTimeMs !== 'number' || !Number.isFinite(d.castTimeMs) || d.castTimeMs < 0)) {
    errs.push('castTimeMs must be a finite number >= 0 when present');
  }
  if (d.range !== undefined && (typeof d.range !== 'number' || !Number.isFinite(d.range) || d.range < 0)) {
    errs.push('range must be a finite number >= 0 when present');
  }
  if (d.areaRadius !== undefined && (typeof d.areaRadius !== 'number' || !Number.isFinite(d.areaRadius) || d.areaRadius < 0)) {
    errs.push('areaRadius must be a finite number >= 0 when present');
  }
  if (d.areaOrigin !== undefined && d.areaOrigin !== 'target' && d.areaOrigin !== 'caster') {
    errs.push("areaOrigin must be 'target' or 'caster' when present");
  }
  if (d.hits !== undefined && (!Number.isSafeInteger(d.hits) || (d.hits as number) < 1)) {
    errs.push('hits must be a positive integer when present');
  }
  if (d.arcDeg !== undefined && (typeof d.arcDeg !== 'number' || !Number.isFinite(d.arcDeg)
    || d.arcDeg <= 0 || d.arcDeg > 360)) {
    errs.push('arcDeg must be finite and in the range (0, 360] when present');
  }
  if (d.arcDeg !== undefined && (!(typeof d.areaRadius === 'number') || d.areaRadius <= 0)) {
    errs.push('arcDeg requires areaRadius > 0');
  }
  if (d.knockback !== undefined) {
    const knockback = d.knockback as Record<string, unknown>;
    if (typeof d.knockback !== 'object' || d.knockback === null || Array.isArray(d.knockback)) {
      errs.push('knockback must be an object when present');
    } else {
      if (typeof knockback.distance !== 'number' || !Number.isFinite(knockback.distance) || knockback.distance <= 0) {
        errs.push('knockback.distance must be a finite number > 0');
      }
      if (typeof knockback.durationMs !== 'number' || !Number.isFinite(knockback.durationMs) || knockback.durationMs <= 0) {
        errs.push('knockback.durationMs must be a finite number > 0');
      }
    }
  }
  if (attackType === 'projectile' && ((typeof d.hits === 'number' && d.hits > 1)
    || d.arcDeg !== undefined || d.knockback !== undefined)) {
    errs.push('projectile abilities do not support direct-hit hits, arcDeg or knockback');
  }
  if (d.pull !== undefined) {
    const pull = d.pull as Record<string, unknown>;
    if (typeof d.pull !== 'object' || d.pull === null || Array.isArray(d.pull)) {
      errs.push('pull must be an object when present');
    } else {
      if (typeof pull.maxRange !== 'number' || !Number.isFinite(pull.maxRange) || pull.maxRange < 0) {
        errs.push('pull.maxRange must be a finite number >= 0');
      }
      if (typeof pull.pullMs !== 'number' || !Number.isFinite(pull.pullMs) || pull.pullMs <= 0) {
        errs.push('pull.pullMs must be a finite number > 0');
      }
      if (typeof pull.stopDistance !== 'number' || !Number.isFinite(pull.stopDistance) || pull.stopDistance < 0) {
        errs.push('pull.stopDistance must be a finite number >= 0');
      }
      if (pull.requireLineOfSight !== undefined && typeof pull.requireLineOfSight !== 'boolean') {
        errs.push('pull.requireLineOfSight must be boolean when present');
      }
    }
  }
  if (d.targeting !== undefined && (typeof d.targeting !== 'string' || !ABILITY_TARGET_MODES.includes(d.targeting as AbilityTargetMode))) {
    errs.push(`targeting must be one of ${ABILITY_TARGET_MODES.join(', ')}`);
  }
  if (d.supportTargeting !== undefined && d.supportTargeting !== 'self' && d.supportTargeting !== 'nearestAlly') {
    errs.push("supportTargeting must be 'self' or 'nearestAlly'");
  }
  if (d.requireLineOfSight !== undefined && typeof d.requireLineOfSight !== 'boolean') {
    errs.push('requireLineOfSight must be boolean when present');
  }
  if (d.animationId !== undefined && (typeof d.animationId !== 'string' || d.animationId.length === 0)) {
    errs.push('animationId must be a non-empty string when present');
  }
  if (d.targeting === 'point' && (!(typeof d.areaRadius === 'number') || !(d.areaRadius > 0))) {
    errs.push('point targeting requires areaRadius > 0');
  }
  if (d.isExecution !== undefined && typeof d.isExecution !== 'boolean') {
    errs.push('isExecution must be boolean when present');
  }
  for (const key of ['appliesStatusIds', 'selfStatusIds', 'cleanseStatusIds', 'removeStatusIds', 'summonStatusIds'] as const) {
    const value = d[key];
    if (value !== undefined && (!Array.isArray(value) || value.some((s) => typeof s !== 'string' || s.length === 0))) {
      errs.push(`${key} must be an array of non-empty strings`);
    }
  }
  if (d.healAmount !== undefined && (typeof d.healAmount !== 'number' || !Number.isFinite(d.healAmount) || d.healAmount < 0)) {
    errs.push('healAmount must be a finite number >= 0');
  }
  if (d.selfDamageFraction !== undefined
    && (typeof d.selfDamageFraction !== 'number' || !Number.isFinite(d.selfDamageFraction)
      || d.selfDamageFraction < 0 || d.selfDamageFraction > 1)) {
    errs.push('selfDamageFraction must be a finite number in the range 0..1');
  }
  errs.push(...validateSummonCap(d.summonCap, 'summonCap'));
  if (d.summon !== undefined) {
    if (!Array.isArray(d.summon)) {
      errs.push('summon must be an array when present');
    } else {
      d.summon.forEach((value, index) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          errs.push(`summon[${index}] must be an object`);
          return;
        }
        const spec = value as Record<string, unknown>;
        if (typeof spec.defId !== 'string' || spec.defId.length === 0) {
          errs.push(`summon[${index}].defId must be a non-empty string`);
        }
        if (!Number.isInteger(spec.count) || (spec.count as number) < 1) {
          errs.push(`summon[${index}].count must be a positive integer`);
        }
        for (const key of ['radius', 'jitter'] as const) {
          if (spec[key] !== undefined && (typeof spec[key] !== 'number' || !Number.isFinite(spec[key] as number) || (spec[key] as number) < 0)) {
            errs.push(`summon[${index}].${key} must be >= 0 when present`);
          }
        }
        if (spec.placement !== undefined && spec.placement !== 'ring' && spec.placement !== 'random' && spec.placement !== 'forward') {
          errs.push(`summon[${index}].placement is invalid`);
        }
        if (spec.infiniteLifetime !== undefined && typeof spec.infiniteLifetime !== 'boolean') {
          errs.push(`summon[${index}].infiniteLifetime must be boolean when present`);
        }
        errs.push(...validateSummonCap(spec.summonCap, `summon[${index}].summonCap`));
      });
    }
  }
  if (d.rotation !== undefined && d.rotation !== 'four-elements') {
    errs.push("rotation must be 'four-elements' when present");
  }
  for (const key of ['rotationVariants', 'directSequence'] as const) {
    const value = d[key];
    if (value !== undefined && (!Array.isArray(value) || value.length === 0
      || value.some((id) => typeof id !== 'string' || id.length === 0))) {
      errs.push(`${key} must be a non-empty array of ability ids when present`);
    }
  }
  if (d.rotation === 'four-elements' && Array.isArray(d.rotationVariants) && d.rotationVariants.length !== 4) {
    errs.push('four-elements rotationVariants must contain exactly four ability ids');
  }
  if (d.heroPassive !== undefined) {
    const passive = d.heroPassive as Record<string, unknown>;
    if (typeof passive !== 'object' || passive === null || Array.isArray(passive)) {
      errs.push('heroPassive must be an object when present');
    } else {
      const kind = passive.kind;
      if (!['lowHpDamage', 'stationaryDamageReduction', 'thirdHitHolyProc', 'distanceProjectileDamage'].includes(String(kind))) {
        errs.push('heroPassive.kind is invalid');
      }
      for (const key of ['maxBonus', 'maxReduction', 'startDistance', 'fullBonusDistance'] as const) {
        if (passive[key] !== undefined && (typeof passive[key] !== 'number' || !Number.isFinite(passive[key] as number) || (passive[key] as number) < 0)) {
          errs.push(`heroPassive.${key} must be a finite number >= 0`);
        }
      }
      if (kind === 'lowHpDamage' && (typeof passive.maxBonus !== 'number' || !Number.isFinite(passive.maxBonus) || passive.maxBonus < 0)) {
        errs.push('lowHpDamage requires maxBonus >= 0');
      }
      if (kind === 'stationaryDamageReduction' && (typeof passive.maxReduction !== 'number' || !Number.isFinite(passive.maxReduction) || passive.maxReduction < 0 || passive.maxReduction > 1)) {
        errs.push('stationaryDamageReduction requires maxReduction in 0..1');
      }
      if (kind === 'thirdHitHolyProc') {
        if (!Number.isSafeInteger(passive.every) || (passive.every as number) < 1) errs.push('thirdHitHolyProc.every must be a positive integer');
        if (typeof passive.amount !== 'number' || !Number.isFinite(passive.amount) || passive.amount < 0) errs.push('thirdHitHolyProc.amount must be >= 0');
        if (typeof passive.selfStatusId !== 'string' || passive.selfStatusId.length === 0) errs.push('thirdHitHolyProc.selfStatusId is required');
        if (passive.maxProcs !== undefined && (!Number.isSafeInteger(passive.maxProcs) || (passive.maxProcs as number) < 0)) errs.push('thirdHitHolyProc.maxProcs must be a non-negative integer');
      }
      if (kind === 'distanceProjectileDamage') {
        for (const key of ['startDistance', 'fullBonusDistance', 'maxBonus'] as const) {
          if (typeof passive[key] !== 'number' || !Number.isFinite(passive[key] as number) || (passive[key] as number) < 0) errs.push(`distanceProjectileDamage.${key} must be >= 0`);
        }
        if (typeof passive.fullBonusDistance === 'number' && typeof passive.startDistance === 'number'
          && passive.fullBonusDistance < passive.startDistance) errs.push('distanceProjectileDamage.fullBonusDistance must be >= startDistance');
      }
    }
  }
  if (d.returningProjectile !== undefined) {
    const returning = d.returningProjectile as Record<string, unknown>;
    if (attackType !== 'projectile' || typeof returning !== 'object' || returning === null || Array.isArray(returning)) {
      errs.push('returningProjectile requires projectile attackType and an object value');
    } else if (returning.speedMult !== undefined && (typeof returning.speedMult !== 'number' || !Number.isFinite(returning.speedMult) || (returning.speedMult as number) <= 0)) {
      errs.push('returningProjectile.speedMult must be > 0');
    }
  }
  if (d.healingCap !== undefined && (typeof d.healingCap !== 'number' || !Number.isFinite(d.healingCap) || d.healingCap < 0)) {
    errs.push('healingCap must be a finite number >= 0');
  }
  if (d.oncePerEncounter !== undefined && typeof d.oncePerEncounter !== 'boolean') {
    errs.push('oncePerEncounter must be boolean when present');
  }
  for (const key of ['cleanseDebuffs', 'cleanseMovementBlock'] as const) {
    if (d[key] !== undefined && typeof d[key] !== 'boolean') errs.push(`${key} must be boolean when present`);
  }
  return errs;
}

// ---------------------------------------------------------------------------
// Summons (minions / deployables / hazards) — data for engine/sim/summons.ts
// ---------------------------------------------------------------------------

/**
 * Summon lifecycle data (attached to the ACTOR def of a minion/hazard/deployable):
 * how it behaves once spawned. Timings are design data; behavior lives in the engine.
 */
export interface KnockbackSpec {
  /** Distance the target is launched (world units). */
  distance: number;
  /** Launch duration in ms (speed = distance / duration). */
  durationMs: number;
}

export interface SummonBehavior {
  /** Hazard: ms between the arm event and the first damaging pulse. */
  armMs?: number;
  /** Hazard/deployable: ms between effect pulses. */
  pulseMs?: number;
  /** Hazard/deployable: total lifetime in ms after (arm / spawn). Absent uses the finite default. */
  lifespanMs?: number;
  /** Definition-wide explicit infinite lifetime for a ground effect. Prefer a spawn-spec override for scene-specific effects. */
  infiniteLifetime?: boolean;
  /** Ground effects are non-solid and rendered as floor zones. Defaults to true for hazards/deployables. */
  groundZone?: boolean;
  /** Ability id used for damage pulses / minion melee (through the damage-event path). */
  abilityId?: string;
  /** Deployable: status applied to player-team actors in range on each pulse. */
  statusId?: string;
  /** Effect radius (pulse range / melee reach). Defaults to the actor radius. */
  effectRange?: number;
  /** Minion: ms between melee attacks. Defaults to pulseMs or 800. */
  attackEveryMs?: number;
  /** Hazard: launching (knockback) applied to targets a pulse hits. */
  knockback?: KnockbackSpec;
  /**
   * Minion: how long (ms) a shared sighting of the player stays actionable —
   * while fresh, a minion without line of sight steers to the last known
   * position (see perception.ts). Defaults to 6000.
   */
  memoryMs?: number;
}

/**
 * Pattern summon spec: N actors of `defId` spawned around the attack origin when the
 * beat's telegraph starts. The def's `kind` picks the event path
 * (minionSpawn / deployablePlace / hazardArm).
 */
export interface SummonSpec {
  defId: string;
  count: number;
  /** Ring radius around the attack origin (default 5). */
  radius?: number;
  /** Random jitter added to the ring radius (default 1.5). */
  jitter?: number;
  /**
   * 'ring' = evenly spaced angles + jitter (default); 'random' = random angles;
   * 'forward' = along the attack aim direction at `radius` (aimed-lane hazards,
   * e.g. spikes on a charge corridor — requires the boss aim).
   */
  placement?: 'ring' | 'random' | 'forward';
  /**
   * Explicit spawn offsets relative to the origin (one per actor, cycled).
   * Takes precedence over placement/radius when present (e.g. a lava ring).
   */
  offsets?: { x: number; y: number }[];
  /** Per-spawn lifetime override. True keeps this effect until its owner/fight ends; false forces finite expiry. */
  infiniteLifetime?: boolean;
  /**
   * Optional cap for this individual summon spec. When an ability cap is also
   * present, both limits apply; absent spec cap does not create a default limit.
   */
  summonCap?: number;
}

// ---------------------------------------------------------------------------
// Actor definitions (data for enemies/bosses; live state lives in engine/sim/actor)
// ---------------------------------------------------------------------------

/** Immutable enemy-kit identity and optional boss-threshold summon content. */
export interface EnemyKitDef {
  subclassId: string;
  bossSummons?: {
    /** Fraction of max HP lost between waves; 0.2 means every 20%. */
    hpStepFraction: number;
    /** Number of distinct mob definitions per wave. */
    count: number;
    /** Candidate unlock mob actor definition ids. */
    mobDefIds: string[];
    /** Optional explicit cap for HP-threshold waves; absent preserves unlimited boss waves. */
    summonCap?: number;
  };
}

/** Optional bounded pattern-AI configuration for an actor definition. */
export interface ActorAiDef {
  /** `basic`/`full` use boss patterns; `abilities` uses the actor's abilityIds through the shared ability runtime. */
  profile?: 'basic' | 'full' | 'abilities';
  /** Optional allow-list of registered boss-pattern ids for pattern-AI actors. */
  patternIds?: string[];
  /** Roll a persistent random subset from the registered boss-pattern catalog. */
  patternPool?: 'boss';
  /** Number of patterns in the rolled subset; defaults to four. */
  patternCount?: number;
}

export interface ActorDef {
  id: string;
  /** Optional presentation name; gameplay identity remains the stable id. */
  name?: string;
  kind: ActorKind;
  team: Team;
  maxHp: number; // > 0
  radius: number; // > 0
  speed: number; // >= 0
  abilityIds?: string[];
  /** Opt-in live pattern AI. Ordinary enemies use the basic profile; bosses may use full. */
  ai?: ActorAiDef;
  /** Damage types this actor is immune to. Ordinary immunity remains effective. */
  immuneTo?: DamageType[];
  /** Explicit initial phase id. REQUIRED for kind 'boss'; omitted for phase-less elites. */
  phase?: PhaseId;
  /** Lifecycle data for minions / deployables / hazards (see SummonBehavior). */
  summonBehavior?: SummonBehavior;
  /** Optional reusable data-only primitive assembly for this actor's view. */
  assembly?: EnemyAssemblyDef;
  /** Optional autonomous patrol. Absent leaves movement to input and simple enemy pursuit. */
  locomotion?: LocomotionDef;
  /** Opt-in hero kit state; ordinary enemies and legacy actors omit it. */
  hero?: HeroActorDef;
  /** Enemy-only subclass identity used by encounters and status reactions. */
  enemyKit?: EnemyKitDef;
}

const ACTOR_KINDS: readonly ActorKind[] = ['player', 'enemy', 'boss', 'elite', 'minion', 'deployable', 'hazard', 'merchant'];
const TEAMS: readonly Team[] = ['player', 'enemy', 'neutral'];

export function validateActorDef(def: unknown): string[] {
  const errs: string[] = [];
  if (typeof def !== 'object' || def === null) return ['expected object'];
  const d = def as Record<string, unknown>;
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  if (d.name !== undefined && (typeof d.name !== 'string' || d.name.length === 0)) {
    errs.push('name must be a non-empty string when present');
  }
  if (typeof d.kind !== 'string' || !ACTOR_KINDS.includes(d.kind as ActorKind)) {
    errs.push(`kind must be one of ${ACTOR_KINDS.join('|')}, got ${String(d.kind)}`);
  }
  if (typeof d.team !== 'string' || !TEAMS.includes(d.team as Team)) {
    errs.push(`team must be one of ${TEAMS.join('|')}, got ${String(d.team)}`);
  }
  if (typeof d.maxHp !== 'number' || !(d.maxHp > 0)) errs.push('maxHp must be > 0');
  if (typeof d.radius !== 'number' || !(d.radius > 0)) errs.push('radius must be > 0');
  if (typeof d.speed !== 'number' || !(d.speed >= 0)) errs.push('speed must be >= 0');
  if (d.abilityIds !== undefined) {
    if (!Array.isArray(d.abilityIds) || d.abilityIds.some((s) => typeof s !== 'string' || s.length === 0)) {
      errs.push('abilityIds must be an array of non-empty strings');
    }
  }
  if (d.ai !== undefined) {
    if (typeof d.ai !== 'object' || d.ai === null || Array.isArray(d.ai)) {
      errs.push('ai must be an object when present');
    } else {
      const ai = d.ai as Record<string, unknown>;
      if (ai.profile !== undefined && ai.profile !== 'basic' && ai.profile !== 'full' && ai.profile !== 'abilities') {
        errs.push("ai.profile must be 'basic', 'full' or 'abilities'");
      }
      if (ai.patternIds !== undefined) {
        if (!Array.isArray(ai.patternIds) || ai.patternIds.length === 0 || ai.patternIds.some((id) => typeof id !== 'string' || id.length === 0)) {
          errs.push('ai.patternIds must be a non-empty array of non-empty strings');
        }
      }
      if (ai.patternPool !== undefined && ai.patternPool !== 'boss') errs.push("ai.patternPool must be 'boss'");
      if (ai.patternPool !== undefined && ai.profile !== 'abilities') {
        errs.push('ai.patternPool requires the abilities profile (hybrid ability + pattern AI)');
      }
      if (ai.patternPool !== undefined && ai.patternIds !== undefined) {
        errs.push('ai.patternPool and ai.patternIds are mutually exclusive');
      }
      if (ai.patternCount !== undefined
        && (!Number.isSafeInteger(ai.patternCount) || (ai.patternCount as number) < 1 || (ai.patternCount as number) > 32)) {
        errs.push('ai.patternCount must be an integer in the range 1..32');
      }
      if (ai.patternCount !== undefined && ai.patternPool === undefined) {
        errs.push('ai.patternCount requires ai.patternPool');
      }
    }
  }
  if (d.immuneTo !== undefined) {
    if (!Array.isArray(d.immuneTo) || d.immuneTo.some((t) => typeof t !== 'string' || !isDamageType(t))) {
      errs.push('immuneTo must be an array of DamageType');
    }
  }
  if (d.phase !== undefined && (typeof d.phase !== 'string' || !PHASE_ORDER.includes(d.phase as PhaseId))) {
    errs.push(`phase must be one of ${PHASE_ORDER.join('|')}, got ${String(d.phase)}`);
  }
  if (d.kind === 'boss' && d.phase === undefined) {
    errs.push('boss actors must declare an explicit initial phase (PhaseId)');
  }
  if (d.hero !== undefined) {
    const hero = d.hero as Record<string, unknown>;
    if (typeof hero !== 'object' || hero === null || Array.isArray(hero)) {
      errs.push('hero must be an object when present');
    } else {
      if (typeof hero.heroClass !== 'string' || !['warrior', 'rogue', 'mage', 'demonologist'].includes(hero.heroClass)) {
        errs.push('hero.heroClass is invalid');
      }
      if (hero.subclassId !== undefined
        && (typeof hero.subclassId !== 'string' || hero.subclassId.length === 0)) {
        errs.push('hero.subclassId must be a non-empty string when present');
      }
    }
  }
  if (d.enemyKit !== undefined) {
    const kit = d.enemyKit as Record<string, unknown>;
    if (typeof kit !== 'object' || kit === null || Array.isArray(kit)) {
      errs.push('enemyKit must be an object');
    } else {
      if (typeof kit.subclassId !== 'string' || kit.subclassId.length === 0) {
        errs.push('enemyKit.subclassId must be a non-empty string');
      }
      if (kit.bossSummons !== undefined) {
        const summons = kit.bossSummons as Record<string, unknown>;
        if (typeof summons !== 'object' || summons === null || Array.isArray(summons)) {
          errs.push('enemyKit.bossSummons must be an object');
        } else {
          if (typeof summons.hpStepFraction !== 'number' || !Number.isFinite(summons.hpStepFraction)
            || (summons.hpStepFraction as number) <= 0 || (summons.hpStepFraction as number) > 1) {
            errs.push('enemyKit.bossSummons.hpStepFraction must be in the range (0, 1]');
          }
          if (!Number.isSafeInteger(summons.count) || (summons.count as number) < 1) {
            errs.push('enemyKit.bossSummons.count must be a positive integer');
          }
          if (!Array.isArray(summons.mobDefIds) || summons.mobDefIds.length === 0
            || summons.mobDefIds.some((id) => typeof id !== 'string' || id.length === 0)) {
            errs.push('enemyKit.bossSummons.mobDefIds must be a non-empty array of non-empty strings');
          }
          errs.push(...validateSummonCap(summons.summonCap, 'enemyKit.bossSummons.summonCap'));
        }
      }
    }
  }
  if (d.assembly !== undefined) {
    errs.push(...validateEnemyAssemblyDef(d.assembly).map((error) => `assembly.${error}`));
  }
  if (d.locomotion !== undefined) {
    errs.push(...validateLocomotionDef(d.locomotion).map((error) => `locomotion.${error}`));
  }
  if (d.summonBehavior !== undefined) {
    const sb = d.summonBehavior as Record<string, unknown>;
    if (typeof sb !== 'object' || sb === null) {
      errs.push('summonBehavior must be an object when present');
    } else {
      for (const k of ['armMs', 'pulseMs', 'lifespanMs', 'effectRange', 'attackEveryMs', 'memoryMs'] as const) {
        if (sb[k] !== undefined && (typeof sb[k] !== 'number' || !((sb[k] as number) > 0))) {
          errs.push(`summonBehavior.${k} must be > 0 when present`);
        }
      }
      if (sb.abilityId !== undefined && (typeof sb.abilityId !== 'string' || sb.abilityId.length === 0)) {
        errs.push('summonBehavior.abilityId must be a non-empty string when present');
      }
      if (sb.statusId !== undefined && (typeof sb.statusId !== 'string' || sb.statusId.length === 0)) {
        errs.push('summonBehavior.statusId must be a non-empty string when present');
      }
      if (sb.infiniteLifetime !== undefined && typeof sb.infiniteLifetime !== 'boolean') {
        errs.push('summonBehavior.infiniteLifetime must be a boolean when present');
      }
      if (sb.groundZone !== undefined && typeof sb.groundZone !== 'boolean') {
        errs.push('summonBehavior.groundZone must be a boolean when present');
      }
      if (sb.infiniteLifetime === true && sb.lifespanMs !== undefined) {
        errs.push('summonBehavior.infiniteLifetime and lifespanMs are mutually exclusive');
      }
      if (sb.knockback !== undefined) {
        const kb = sb.knockback as Record<string, unknown>;
        if (typeof kb !== 'object' || kb === null) errs.push('summonBehavior.knockback must be an object when present');
        else {
          if (typeof kb.distance !== 'number' || !(kb.distance > 0)) errs.push('summonBehavior.knockback.distance must be > 0');
          if (typeof kb.durationMs !== 'number' || !(kb.durationMs > 0)) errs.push('summonBehavior.knockback.durationMs must be > 0');
        }
      }
    }
  }
  return errs;
}

// ---------------------------------------------------------------------------
// Boss AI hints (read by engine/sim/ai.ts; content authors them per pattern)
// ---------------------------------------------------------------------------

/** Preferred player-distance band for a pattern (world units). */
export interface AiRange {
  min?: number;
  max?: number;
}

export type AiIntentId = 'engage' | 'zone' | 'summon' | 'exploit' | 'hook' | 'ultimate'
  | 'interrupt' | 'punish' | 'survive' | 'burst' | 'reposition';

/** Situation-dependent attractiveness of a pattern (see engine/sim/ai.ts). */
export interface BossPatternAi {
  range?: AiRange;
  /** Base attractiveness (default 1). */
  weight?: number;
  farBonus?: number;
  farAt?: number;
  closeBonus?: number;
  closeAt?: number;
  /** Optional tactical classification used by situational AI scoring. */
  attackType?: 'melee' | 'projectile' | 'area' | 'summon' | 'charge' | 'hook' | 'zone';
  mobility?: 'none' | 'dash' | 'blink' | 'pull';
  situationalIntents?: AiIntentId[];
  addsPenalty?: number;
  addsAt?: number;
  allowRepeat?: boolean;
  /** Per-pattern AI cooldown in ms: after a cast the boss will not pick it again for this long. */
  cooldownMs?: number;
  /**
   * Intent affinities: how well this pattern serves each AI intent (e.g. { engage: 1.2,
   * zone: 0.4 }). The decision engine adds intentScore × affinity to the pattern score.
   */
  intents?: Record<string, number>;
  /**
   * Decision CHAIN: after this pattern resolves, the next cast is planned as this
   * pattern (if it is still phase-legal and off cooldown and its conditions hold).
   * Full-profile brains only.
   */
  followUp?: AiFollowUp;
}

/** Planned follow-up cast (decision chain step). */
export interface AiFollowUp {
  patternId: string;
  /** Only when the player was successfully pulled by this cast (hook combos). */
  onlyIfPulled?: boolean;
  /** Only when the player is frozen/stunned when the plan resolves. */
  onlyIfFrozen?: boolean;
  /**
   * How long the plan stays armed (ms). Absent = decision-scoped: it must fire on the
   * very next decision or it is dropped. Give it a TTL for plans that need time to
   * ripen (e.g. a totem that has to stack a freeze first).
   */
  ttlMs?: number;
  /** Optional continuation of the same tactical plan after this step is consumed. */
  next?: AiFollowUp;
}

function validateAiFollowUp(value: unknown, path: string, errs: string[], seen = new Set<unknown>()): void {
  if (typeof value !== 'object' || value === null) {
    errs.push(`${path} must be an object when present`);
    return;
  }
  if (seen.has(value)) {
    errs.push(`${path} must not contain a cycle`);
    return;
  }
  seen.add(value);
  const fu = value as Record<string, unknown>;
  if (typeof fu.patternId !== 'string' || fu.patternId.length === 0) {
    errs.push(`${path}.patternId must be a non-empty string`);
  }
  for (const k of ['onlyIfPulled', 'onlyIfFrozen'] as const) {
    if (fu[k] !== undefined && typeof fu[k] !== 'boolean') errs.push(`${path}.${k} must be boolean when present`);
  }
  if (fu.ttlMs !== undefined && (typeof fu.ttlMs !== 'number' || !(fu.ttlMs > 0))) {
    errs.push(`${path}.ttlMs must be a number > 0`);
  }
  if (fu.next !== undefined) validateAiFollowUp(fu.next, `${path}.next`, errs, seen);
}

function collectAiFollowUpIds(value: unknown, ids: string[] = [], seen = new Set<unknown>()): string[] {
  if (typeof value !== 'object' || value === null || seen.has(value)) return ids;
  seen.add(value);
  const fu = value as Record<string, unknown>;
  if (typeof fu.patternId === 'string' && fu.patternId.length > 0) ids.push(fu.patternId);
  if (fu.next !== undefined) collectAiFollowUpIds(fu.next, ids, seen);
  return ids;
}

/**
 * Forced-displacement spec ("hook"): on the beat's active window, player-team actors
 * inside the danger area are dragged toward the caster.
 */
export interface PullSpec {
  /** Only targets within this distance from the origin can be caught. */
  maxRange: number;
  /** If true (default), a target behind a blocking obstacle is NOT caught. */
  requireLineOfSight?: boolean;
  /** Duration of the drag in ms. */
  pullMs: number;
  /** The target stops this far from the caster (centre to centre). */
  stopDistance: number;
}

// ---------------------------------------------------------------------------
// Boss pattern definitions (Soulslike, data-driven)
// ---------------------------------------------------------------------------

export type ZoneShape = (
  | { shape: 'circle'; radius: number }
  | { shape: 'aabb'; w: number; h: number }
  /** Sector with apex at the origin, facing +x before rotation. angleDeg = full opening. */
  | { shape: 'cone'; radius: number; angleDeg: number }
  /** Donut centered on the origin. */
  | { shape: 'ring'; innerRadius: number; outerRadius: number }
  /** Capsule from the origin along +x. */
  | { shape: 'line'; length: number; width: number }
  /**
   * Two perpendicular bars crossing at the zone center (a plus sign): bar 1 along +x,
   * bar 2 along +y, both `length` long and `width` thick. rotationDeg 0 → "+",
   * rotationDeg 45 → "X". Used for alternating +/X lane patterns.
   */
  | { shape: 'cross'; length: number; width: number }
  /**
   * One bar through the zone center along +x: `length` long, `width` thick (a strip).
   * Spin it with spinDegPerSec for rotating-beam patterns.
   */
  | { shape: 'bar'; length: number; width: number }
) & {
  /** Optional offset from the attack origin (safe segments are pattern-specific geometry). */
  offset?: { x: number; y: number };
  /** Rotation around the zone center in degrees (world coords, +y is screen-down). */
  rotationDeg?: number;
  /**
   * Angular velocity in degrees per second, applied while the beat's telegraph runs
   * (rotation = rotationDeg + spinDegPerSec * elapsedSeconds). Positive = clockwise in
   * screen coords (+x toward +y). Used for rotating strip / cross patterns.
   */
  spinDegPerSec?: number;
};

/**
 * How multiple safe segments combine for a composite boss beat.
 * - `union`: entering any safe segment is enough (legacy behavior).
 * - `intersection`: every safe segment must contain the player.
 */
export type SafeZoneMode = 'union' | 'intersection';

/**
 * Random safe-zone spawn rule: the safe circle appears somewhere NEAR the player,
 * inside the intersection of the attack's danger circle around the origin and the
 * playfield bounds around the origin. Resolved once per beat entry with the world's
 * seeded RNG (deterministic for replays/tests).
 */
export interface SafeSpawnRule {
  /** Radius of the spawned safe circle. */
  radius: number;
  /** Minimum center-to-center distance from the (first living) player. */
  minDist: number;
  /** Maximum center-to-center distance from the player ("slightly beside them"). */
  maxDist: number;
  /** Playfield rectangle centered on the attack origin the WHOLE circle must fit in. */
  bounds?: { w: number; h: number };
}

/**
 * Temporary wall segment spawned at beat entry (local frame: +x along the aim,
 * +y lateral): a straight segment from (along−length/2, side) to
 * (along+length/2, side) relative to the attack origin, removed after ttlMs.
 */
export interface TempWallSpec {
  along: number;
  side: number;
  length: number;
  thickness: number;
  ttlMs: number;
}

/**
 * One beat of a multi-stage pattern: telegraph (windup) → active (detonation).
 * Geometry is relative to the attack origin (the boss position at the pattern start).
 */
export interface BossPatternStage {
  telegraphMs: number; // > 0
  activeMs: number; // > 0
  /** Legacy single danger shape. Mutually exclusive with `dangerAreas`. */
  dangerArea?: ZoneShape;
  /** Complete composite footprint; mutually exclusive with `dangerArea`. */
  dangerAreas?: ZoneShape[];
  safeSegments?: ZoneShape[];
  /** Safe-segment combination; composite beats default to `intersection`. */
  safeMode?: SafeZoneMode;
  execution?: boolean;
  abilityId?: string;
  /** Optional per-stage cue shown while THIS beat telegraphs. */
  hint?: string;
  /**
   * Continuous damage: when set, the active window is a PERSISTENT damaging zone that
   * hurts every `damageTickMs` (instead of a single detonation at the window start).
   */
  damageTickMs?: number;
  /**
   * When the spin runs: 'telegraph' (default — the zone spins while charging and hits
   * once at detonation) or 'active' (the zone charges STILL, then spins and keeps
   * damaging through the whole active window).
   */
  spinDuring?: 'telegraph' | 'active';
  /** Random safe circle spawned near the player when this beat starts. */
  safeSpawn?: SafeSpawnRule;
  /** Summons spawned when this beat's telegraph starts (minions/deployables/hazards). */
  summon?: SummonSpec[];
  /** Optional per-owner cap for summons from this beat; absent means unlimited. */
  summonCap?: number;
  /**
   * The caster is INVULNERABLE for the whole duration of this beat (telegraph +
   * active): all damage is blocked and executions are rejected. The controller
   * sets/clears actor.invulnerable automatically (also on leash reset / death).
   */
  invulnerableWhileCasting?: boolean;
  /**
   * Random active-window duration: rolled per beat entry, uniform in [min, max].
   * The effective median is (min + max) / 2. Replaces `activeMs` when present.
   */
  randomActiveMs?: { min: number; max: number };
  /** Forced displacement on the active window (hook/drag). See PullSpec. */
  pull?: PullSpec;
  /** Temporary walls raised at beat entry (e.g. funnel walls before a charge). */
  tempWalls?: TempWallSpec[];
  /**
   * Aim tracking (requires aimAtPlayer on the pattern): while the beat telegraphs,
   * the aim rotation follows the first living player-team actor until this many ms
   * BEFORE the active window, then locks. Gives aimed casts (e.g. a hook) a
   * readable tracking windup with a final dodge window. Absent = aim fixed at cast
   * start. Must be < telegraphMs.
   */
  aimTrackLockMs?: number;
}

/**
 * A boss attack pattern describes: readable telegraph (telegraphMs) → danger area →
 * optional safe segments relative to THIS attack → active hit window (activeMs) →
 * recovery/opening (recoveryMs) that creates the punish window. Phase constraints are
 * explicit PhaseId values — no zero-based implicit indexing.
 *
 * All timings are design data supplied by content; no live numbers are assumed here.
 */
export interface BossPatternDef {
  id: string;
  /** Explicit phases in which this pattern may be selected. Non-empty. */
  phases: PhaseId[];
  /** Readable windup before the active hit. > 0 (required for single-shot patterns) */
  telegraphMs?: number;
  /** Active hit window. > 0 (required for single-shot patterns) */
  activeMs?: number;
  /** Recovery / opening after the hit — the punish window. > 0 */
  recoveryMs: number;
  /** Legacy single danger geometry; mutually exclusive with `dangerAreas`. */
  dangerArea?: ZoneShape;
  /** Complete composite geometry; areas form a union and hits are resolved once. */
  dangerAreas?: ZoneShape[];
  /** Safe areas relative to this attack; safety is pattern-specific, never permanent. */
  safeSegments?: ZoneShape[];
  /** Safe-segment combination; composite beats default to `intersection`. */
  safeMode?: SafeZoneMode;
  /** Continuous damage (single-shot patterns): see BossPatternStage.damageTickMs. */
  damageTickMs?: number;
  /** Spin timing (single-shot patterns): see BossPatternStage.spinDuring. */
  spinDuring?: 'telegraph' | 'active';
  /** Random safe circle near the player (single-shot patterns): see SafeSpawnRule. */
  safeSpawn?: SafeSpawnRule;
  /** Summons spawned at telegraph start (single-shot patterns): see SummonSpec. */
  summon?: SummonSpec[];
  /** Optional per-owner cap for this pattern's summons; absent means unlimited. */
  summonCap?: number;
  /** Caster invulnerability while this beat casts (single-shot patterns). */
  invulnerableWhileCasting?: boolean;
  /** Random active-window duration (single-shot patterns): see BossPatternStage.randomActiveMs. */
  randomActiveMs?: { min: number; max: number };
  /** Forced displacement on the active window (single-shot patterns): see PullSpec. */
  pull?: PullSpec;
  /** Temporary walls at beat entry (single-shot patterns). */
  tempWalls?: TempWallSpec[];
  /** Aim tracking lock (single-shot patterns): see BossPatternStage.aimTrackLockMs. */
  aimTrackLockMs?: number;
  /**
   * Multi-stage pattern: an ordered list of `telegraph → active` beats. Each stage has
   * its own telegraph, geometry and hit. When present, it REPLACES the single-shot
   * fields above (telegraphMs / activeMs / dangerArea / safeSegments / execution /
   * abilityId are ignored for this pattern). The final recovery (recoveryMs) opens the
   * punish window once, after the last stage.
   */
  stages?: BossPatternStage[];
  /**
   * If true, standing in the danger area at detonation may apply the explicit lethal
   * execution rule. Optional and separate from ordinary damage. Absent = false.
   */
  execution?: boolean;
  /** Optional ability reference for the active hit. */
  abilityId?: string;
  /**
   * Aim the whole attack at the nearest living player-team actor when the telegraph
   * starts: the zones are rotated by (aim angle). Shapes face +x before rotation.
   */
  aimAtPlayer?: boolean;
  /**
   * Background threat: when the controller enables parallel threats
   * (`parallelThreats`), this pattern is cast in the BACKGROUND slot concurrently
   * with a main pattern (max 2 attacks live: one main + one background). Without
   * parallel threats it is never cast, and it is never part of the main rotation.
   * A phase must keep at least one non-parallel pattern as its main rotation.
   */
  parallel?: boolean;
  /**
   * AI hints: how attractive this pattern is in a given situation (player distance,
   * recent usage, adds). Absent = neutral (score 1).  See engine/sim/ai.ts.
   */
  ai?: BossPatternAi;
  /** Player-facing cue shown while this pattern telegraphs (content data, not UI). */
  hint?: string;
}

export function validateBossPatternDef(def: unknown): string[] {
  const errs: string[] = [];
  if (typeof def !== 'object' || def === null) return ['expected object'];
  const d = def as Record<string, unknown>;
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  if (!Array.isArray(d.phases) || d.phases.length === 0) {
    errs.push('phases must be a non-empty array of explicit PhaseId values');
  } else {
    for (const p of d.phases) {
      if (typeof p !== 'string' || !PHASE_ORDER.includes(p as PhaseId)) {
        errs.push(`phases contains unknown phase id ${String(p)}`);
      }
    }
  }
  if (typeof d.recoveryMs !== 'number' || !(d.recoveryMs > 0)) errs.push('recoveryMs must be > 0');
  if (d.parallel !== undefined && typeof d.parallel !== 'boolean') errs.push('parallel must be a boolean when present');
  const hasStages = d.stages !== undefined;
  if (!hasStages) {
    for (const k of ['telegraphMs', 'activeMs'] as const) {
      if (typeof d[k] !== 'number' || !(d[k] as number > 0)) errs.push(`${k} must be > 0 (or provide stages)`);
    }
  }
  const zone = (z: unknown, path: string): void => {
    if (typeof z !== 'object' || z === null) {
      errs.push(`${path} must be an object`);
      return;
    }
    const zz = z as Record<string, unknown>;
    if (zz.offset !== undefined) {
      const o = zz.offset as Record<string, unknown>;
      if (typeof o !== 'object' || o === null || typeof o.x !== 'number' || typeof o.y !== 'number' || !Number.isFinite(o.x) || !Number.isFinite(o.y)) {
        errs.push(`${path}.offset must be {x,y} finite numbers`);
      }
    }
    if (zz.rotationDeg !== undefined && (typeof zz.rotationDeg !== 'number' || !Number.isFinite(zz.rotationDeg))) {
      errs.push(`${path}.rotationDeg must be a finite number when present`);
    }
    if (zz.spinDegPerSec !== undefined && (typeof zz.spinDegPerSec !== 'number' || !Number.isFinite(zz.spinDegPerSec))) {
      errs.push(`${path}.spinDegPerSec must be a finite number when present`);
    }
    if (zz.shape === 'circle') {
      if (typeof zz.radius !== 'number' || !(zz.radius > 0)) errs.push(`${path}.radius must be > 0`);
    } else if (zz.shape === 'aabb') {
      if (typeof zz.w !== 'number' || !(zz.w > 0)) errs.push(`${path}.w must be > 0`);
      if (typeof zz.h !== 'number' || !(zz.h > 0)) errs.push(`${path}.h must be > 0`);
    } else if (zz.shape === 'cone') {
      if (typeof zz.radius !== 'number' || !(zz.radius > 0)) errs.push(`${path}.radius must be > 0`);
      if (typeof zz.angleDeg !== 'number' || !(zz.angleDeg > 0) || !(zz.angleDeg <= 360)) {
        errs.push(`${path}.angleDeg must be in (0, 360]`);
      }
    } else if (zz.shape === 'ring') {
      const inner = zz.innerRadius;
      const outer = zz.outerRadius;
      if (typeof inner !== 'number' || !(inner > 0)) errs.push(`${path}.innerRadius must be > 0`);
      if (typeof outer !== 'number' || (typeof inner === 'number' && !(outer > inner))) {
        errs.push(`${path}.outerRadius must be > innerRadius`);
      }
    } else if (zz.shape === 'line') {
      if (typeof zz.length !== 'number' || !(zz.length > 0)) errs.push(`${path}.length must be > 0`);
      if (typeof zz.width !== 'number' || !(zz.width > 0)) errs.push(`${path}.width must be > 0`);
    } else if (zz.shape === 'cross') {
      if (typeof zz.length !== 'number' || !(zz.length > 0)) errs.push(`${path}.length must be > 0`);
      if (typeof zz.width !== 'number' || !(zz.width > 0)) errs.push(`${path}.width must be > 0`);
    } else if (zz.shape === 'bar') {
      if (typeof zz.length !== 'number' || !(zz.length > 0)) errs.push(`${path}.length must be > 0`);
      if (typeof zz.width !== 'number' || !(zz.width > 0)) errs.push(`${path}.width must be > 0`);
    } else {
      errs.push(`${path}.shape must be 'circle' | 'aabb' | 'cone' | 'ring' | 'line' | 'cross' | 'bar'`);
    }
  };

  /** Validate one or more danger shapes while keeping the legacy field optional. */
  const danger = (obj: Record<string, unknown>, path: string): void => {
    let count = 0;
    if (obj.dangerArea !== undefined && obj.dangerAreas !== undefined) {
      errs.push(`${path} must define exactly one of dangerArea or dangerAreas`);
    }
    if (obj.dangerArea !== undefined) {
      zone(obj.dangerArea, `${path}.dangerArea`);
      count += 1;
    }
    if (obj.dangerAreas !== undefined) {
      if (!Array.isArray(obj.dangerAreas) || obj.dangerAreas.length === 0) {
        errs.push(`${path}.dangerAreas must be a non-empty array when present`);
      } else {
        obj.dangerAreas.forEach((area, i) => {
          zone(area, `${path}.dangerAreas[${i}]`);
          count += 1;
        });
      }
    }
    if (count === 0) errs.push(`${path} must define dangerArea or a non-empty dangerAreas`);
  };

  const safeMode = (obj: Record<string, unknown>, path: string): void => {
    if (obj.safeMode !== undefined && obj.safeMode !== 'union' && obj.safeMode !== 'intersection') {
      errs.push(`${path}.safeMode must be 'union' | 'intersection' when present`);
    }
  };

  /** Validate continuous-damage and spin-timing fields (stage or single-shot). */
  const tickFields = (obj: Record<string, unknown>, path: string): void => {
    if (obj.damageTickMs !== undefined) {
      if (typeof obj.damageTickMs !== 'number' || !(obj.damageTickMs > 0)) {
        errs.push(`${path}.damageTickMs must be > 0 when present`);
      }
    }
    if (obj.spinDuring !== undefined && obj.spinDuring !== 'telegraph' && obj.spinDuring !== 'active') {
      errs.push(`${path}.spinDuring must be 'telegraph' | 'active' when present`);
    }
    if (obj.invulnerableWhileCasting !== undefined && typeof obj.invulnerableWhileCasting !== 'boolean') {
      errs.push(`${path}.invulnerableWhileCasting must be boolean when present`);
    }
    errs.push(...validateSummonCap(obj.summonCap, `${path}.summonCap`));
    if (obj.summon !== undefined) {
      if (!Array.isArray(obj.summon)) {
        errs.push(`${path}.summon must be an array when present`);
      } else {
        obj.summon.forEach((sm, i) => {
          const s2 = sm as Record<string, unknown>;
          if (typeof s2 !== 'object' || s2 === null) {
            errs.push(`${path}.summon[${i}] must be an object`);
            return;
          }
          if (typeof s2.defId !== 'string' || s2.defId.length === 0) errs.push(`${path}.summon[${i}].defId must be a non-empty string`);
          if (typeof s2.count !== 'number' || !Number.isInteger(s2.count) || s2.count < 1) {
            errs.push(`${path}.summon[${i}].count must be a positive integer`);
          }
          for (const k of ['radius', 'jitter'] as const) {
            if (s2[k] !== undefined && (typeof s2[k] !== 'number' || !((s2[k] as number) >= 0))) {
              errs.push(`${path}.summon[${i}].${k} must be >= 0 when present`);
            }
          }
          if (s2.placement !== undefined && s2.placement !== 'ring' && s2.placement !== 'random' && s2.placement !== 'forward') {
            errs.push(`${path}.summon[${i}].placement must be 'ring' | 'random' | 'forward' when present`);
          }
          if (s2.infiniteLifetime !== undefined && typeof s2.infiniteLifetime !== 'boolean') {
            errs.push(`${path}.summon[${i}].infiniteLifetime must be boolean when present`);
          }
          errs.push(...validateSummonCap(s2.summonCap, `${path}.summon[${i}].summonCap`));
          if (s2.offsets !== undefined) {
            if (!Array.isArray(s2.offsets) || s2.offsets.length === 0) errs.push(`${path}.summon[${i}].offsets must be a non-empty array when present`);
            else s2.offsets.forEach((off, j) => {
              const oo = off as Record<string, unknown>;
              if (typeof oo !== 'object' || oo === null || typeof oo.x !== 'number' || !Number.isFinite(oo.x) || typeof oo.y !== 'number' || !Number.isFinite(oo.y)) {
                errs.push(`${path}.summon[${i}].offsets[${j}] must be {x,y} finite numbers`);
              }
            });
          }
        });
      }
    }
    if (obj.randomActiveMs !== undefined) {
      const ra = obj.randomActiveMs as Record<string, unknown>;
      if (typeof ra !== 'object' || ra === null) {
        errs.push(`${path}.randomActiveMs must be an object when present`);
      } else {
        if (typeof ra.min !== 'number' || !(ra.min > 0)) errs.push(`${path}.randomActiveMs.min must be > 0`);
        if (typeof ra.max !== 'number' || !(ra.max > 0)) errs.push(`${path}.randomActiveMs.max must be > 0`);
        if (typeof ra.min === 'number' && typeof ra.max === 'number' && !(ra.max >= ra.min)) {
          errs.push(`${path}.randomActiveMs.max must be >= min`);
        }
      }
    }
    if (obj.tempWalls !== undefined) {
      if (!Array.isArray(obj.tempWalls)) {
        errs.push(`${path}.tempWalls must be an array when present`);
      } else {
        obj.tempWalls.forEach((tw, i) => {
          const w = tw as Record<string, unknown>;
          if (typeof w !== 'object' || w === null) {
            errs.push(`${path}.tempWalls[${i}] must be an object`);
            return;
          }
          for (const k of ['along', 'side'] as const) {
            if (typeof w[k] !== 'number' || !Number.isFinite(w[k] as number)) errs.push(`${path}.tempWalls[${i}].${k} must be a finite number`);
          }
          for (const k of ['length', 'thickness', 'ttlMs'] as const) {
            if (typeof w[k] !== 'number' || !((w[k] as number) > 0)) errs.push(`${path}.tempWalls[${i}].${k} must be > 0`);
          }
        });
      }
    }
    if (obj.aimTrackLockMs !== undefined) {
      if (typeof obj.aimTrackLockMs !== 'number' || !Number.isFinite(obj.aimTrackLockMs) || obj.aimTrackLockMs < 0) {
        errs.push(`${path}.aimTrackLockMs must be a finite number >= 0 when present`);
      } else if (typeof obj.telegraphMs === 'number' && obj.aimTrackLockMs >= obj.telegraphMs) {
        errs.push(`${path}.aimTrackLockMs must be < telegraphMs when present`);
      }
    }
    if (obj.pull !== undefined) {
      const pl = obj.pull as Record<string, unknown>;
      if (typeof pl !== 'object' || pl === null) errs.push(`${path}.pull must be an object when present`);
      else {
        if (typeof pl.maxRange !== 'number' || !(pl.maxRange > 0)) errs.push(`${path}.pull.maxRange must be > 0`);
        if (typeof pl.pullMs !== 'number' || !(pl.pullMs > 0)) errs.push(`${path}.pull.pullMs must be > 0`);
        if (typeof pl.stopDistance !== 'number' || !(pl.stopDistance >= 0)) errs.push(`${path}.pull.stopDistance must be >= 0`);
        if (pl.requireLineOfSight !== undefined && typeof pl.requireLineOfSight !== 'boolean') {
          errs.push(`${path}.pull.requireLineOfSight must be boolean when present`);
        }
      }
    }
    if (obj.safeSpawn !== undefined) {
      const ss = obj.safeSpawn as Record<string, unknown>;
      if (typeof ss !== 'object' || ss === null) {
        errs.push(`${path}.safeSpawn must be an object when present`);
        return;
      }
      for (const k of ['radius', 'minDist', 'maxDist'] as const) {
        if (typeof ss[k] !== 'number' || !(ss[k] as number >= 0)) errs.push(`${path}.safeSpawn.${k} must be >= 0`);
      }
      if (typeof ss.radius === 'number' && !(ss.radius > 0)) errs.push(`${path}.safeSpawn.radius must be > 0`);
      if (typeof ss.minDist === 'number' && typeof ss.maxDist === 'number' && !(ss.maxDist >= ss.minDist)) {
        errs.push(`${path}.safeSpawn.maxDist must be >= minDist`);
      }
      if (ss.bounds !== undefined) {
        const b = ss.bounds as Record<string, unknown>;
        if (typeof b !== 'object' || b === null || typeof b.w !== 'number' || typeof b.h !== 'number' || !(b.w > 0) || !(b.h > 0)) {
          errs.push(`${path}.safeSpawn.bounds must be {w,h} with positive numbers`);
        }
      }
    }
  };
  safeMode(d, 'pattern');
  if (hasStages) {
    if (!Array.isArray(d.stages) || d.stages.length === 0) {
      errs.push('stages must be a non-empty array when present');
    } else {
      d.stages.forEach((st, i) => {
        if (typeof st !== 'object' || st === null) {
          errs.push(`stages[${i}] must be an object`);
          return;
        }
        const sst = st as Record<string, unknown>;
        for (const k of ['telegraphMs', 'activeMs'] as const) {
          if (typeof sst[k] !== 'number' || !(sst[k] as number > 0)) errs.push(`stages[${i}].${k} must be > 0`);
        }
        danger(sst, `stages[${i}]`);
        safeMode(sst, `stages[${i}]`);
        if (sst.safeSegments !== undefined) {
          if (!Array.isArray(sst.safeSegments)) errs.push(`stages[${i}].safeSegments must be an array when present`);
          else sst.safeSegments.forEach((sg, j) => zone(sg, `stages[${i}].safeSegments[${j}]`));
        }
        if (sst.execution !== undefined && typeof sst.execution !== 'boolean') {
          errs.push(`stages[${i}].execution must be boolean when present`);
        }
        if (sst.abilityId !== undefined && (typeof sst.abilityId !== 'string' || sst.abilityId.length === 0)) {
          errs.push(`stages[${i}].abilityId must be a non-empty string when present`);
        }
        if (sst.hint !== undefined && (typeof sst.hint !== 'string' || sst.hint.length === 0)) {
          errs.push(`stages[${i}].hint must be a non-empty string when present`);
        }
        tickFields(sst, `stages[${i}]`);
      });
    }
    // A stage pattern's recovery is still required (the punish window); single-shot
    // timing fields are ignored but not validated when stages are present.
  } else {
    danger(d, 'pattern');
    tickFields(d, 'pattern');
    if (d.safeSegments !== undefined) {
      if (!Array.isArray(d.safeSegments)) errs.push('safeSegments must be an array when present');
      else d.safeSegments.forEach((s, i) => zone(s, `safeSegments[${i}]`));
    }
    if (d.execution !== undefined && typeof d.execution !== 'boolean') {
      errs.push('execution must be boolean when present');
    }
    if (d.abilityId !== undefined && (typeof d.abilityId !== 'string' || d.abilityId.length === 0)) {
      errs.push('abilityId must be a non-empty string when present');
    }
  }
  if (d.aimAtPlayer !== undefined && typeof d.aimAtPlayer !== 'boolean') {
    errs.push('aimAtPlayer must be boolean when present');
  }
  if (d.ai !== undefined) {
    const ai = d.ai as Record<string, unknown>;
    if (typeof ai !== 'object' || ai === null) errs.push('ai must be an object when present');
    else {
      for (const k of ['weight', 'farBonus', 'farAt', 'closeBonus', 'closeAt', 'addsPenalty', 'addsAt', 'cooldownMs'] as const) {
        if (ai[k] !== undefined && (typeof ai[k] !== 'number' || !Number.isFinite(ai[k] as number))) {
          errs.push(`ai.${k} must be a finite number when present`);
        }
      }
      if (ai.allowRepeat !== undefined && typeof ai.allowRepeat !== 'boolean') errs.push('ai.allowRepeat must be boolean when present');
      if (ai.attackType !== undefined && !['melee', 'projectile', 'area', 'summon', 'charge', 'hook', 'zone'].includes(ai.attackType as string)) {
        errs.push('ai.attackType has an unsupported value');
      }
      if (ai.mobility !== undefined && !['none', 'dash', 'blink', 'pull'].includes(ai.mobility as string)) {
        errs.push('ai.mobility has an unsupported value');
      }
      if (ai.situationalIntents !== undefined) {
        if (!Array.isArray(ai.situationalIntents) || ai.situationalIntents.some((id) => typeof id !== 'string')) {
          errs.push('ai.situationalIntents must be an array of intent ids');
        }
      }
      if (ai.cooldownMs !== undefined && (typeof ai.cooldownMs !== 'number' || !(ai.cooldownMs >= 0))) errs.push('ai.cooldownMs must be a number >= 0');
      if (ai.intents !== undefined) {
        const it = ai.intents as Record<string, unknown>;
        if (typeof it !== 'object' || it === null) errs.push('ai.intents must be an object when present');
        else {
          for (const [k, v] of Object.entries(it)) {
            if (typeof v !== 'number' || !Number.isFinite(v)) errs.push(`ai.intents.${k} must be a finite number`);
          }
        }
      }
      if (ai.followUp !== undefined) validateAiFollowUp(ai.followUp, 'ai.followUp', errs);
      if (ai.range !== undefined) {
        const r = ai.range as Record<string, unknown>;
        if (typeof r !== 'object' || r === null) errs.push('ai.range must be an object when present');
        else {
          for (const k of ['min', 'max'] as const) {
            if (r[k] !== undefined && (typeof r[k] !== 'number' || !(r[k] as number >= 0))) errs.push(`ai.range.${k} must be a number >= 0`);
          }
          if (typeof r.min === 'number' && typeof r.max === 'number' && !(r.max >= r.min)) errs.push('ai.range.max must be >= min');
        }
      }
    }
  }
  if (d.hint !== undefined && (typeof d.hint !== 'string' || d.hint.length === 0)) {
    errs.push('hint must be a non-empty string when present');
  }
  return errs;
}

// ---------------------------------------------------------------------------
// Definition set: registries + cross-reference validation
// ---------------------------------------------------------------------------

export interface DefinitionSet {
  statuses: Registry<StatusDef>;
  abilities: Registry<AbilityDef>;
  /** Player hero combat definitions, separate from enemy adaptations with the same kit ids. */
  heroCombatAbilities: Registry<AbilityDef>;
  /** Immutable projectile motion/collision definitions, separate from abilities. */
  projectiles: Registry<ProjectileDef>;
  /** Owned-skill level data and authored synergy recipes. */
  skills: Registry<SkillProgressionDef>;
  synergies: Registry<SkillSynergyDef>;
  /** Immutable offer metadata; live owned-skill state stays on actors. */
  abilityCatalog: Registry<AbilityCatalogDef>;
  /** Immutable subclass kits and their scheduling/metadata bindings. */
  heroKits?: readonly HeroKitDefinition[];
  /** Separate base-class 1+2+1 kits; never included in the 16 subclass kits. */
  baseHeroKits?: readonly HeroBaseKitDefinition[];
  /** Optional hero ability bindings. Existing definition sets remain valid without them. */
  heroAbilities?: readonly HeroAbilityDefinition[];
  actors: Registry<ActorDef>;
  skeletons: Registry<SkeletonDef>;
  bossPatterns: Registry<BossPatternDef>;
  /** Returns [] if every cross-reference resolves; otherwise a list of problems. */
  validateReferences(): string[];
}

const wrap = (fn: (def: unknown) => string[]) =>
  (def: unknown): string | null => {
    const e = fn(def);
    return e.length ? e.join('; ') : null;
  };

export function createDefinitionSet(): DefinitionSet {
  const statuses = new Registry<StatusDef>(wrap(validateStatusDef));
  const abilities = new Registry<AbilityDef>(wrap(validateAbilityDef));
  const heroCombatAbilities = new Registry<AbilityDef>(wrap(validateAbilityDef));
  const projectiles = new Registry<ProjectileDef>(wrap(validateProjectileDef));
  const skills = new Registry<SkillProgressionDef>(wrap(validateSkillProgressionDef));
  const synergies = new Registry<SkillSynergyDef>(wrap(validateSkillSynergyDef));
  const abilityCatalog = new Registry<AbilityCatalogDef>(wrap(validateAbilityCatalogDef));
  const actors = new Registry<ActorDef>(wrap(validateActorDef));
  const skeletons = new Registry<SkeletonDef>(wrap(validateSkeletonDef));
  const bossPatterns = new Registry<BossPatternDef>(wrap(validateBossPatternDef));

  return {
    statuses,
    abilities,
    heroCombatAbilities,
    projectiles,
    skills,
    synergies,
    abilityCatalog,
    actors,
    skeletons,
    bossPatterns,
    validateReferences(): string[] {
      const errs: string[] = [];
      const heroKits = this.heroKits;
      const baseHeroKits = this.baseHeroKits;
      const heroAbilities = this.heroAbilities;
      const heroKitList = Array.isArray(heroKits) ? heroKits : [];
      if (baseHeroKits) errs.push(...validateHeroBaseKitDefinitions(baseHeroKits));
      const heroAbilityList = Array.isArray(heroAbilities) ? heroAbilities : [];
      if (heroKits) errs.push(...validateHeroKitDefinitions(heroKits));
      if (heroAbilities) {
        errs.push(...validateHeroAbilityDefinitions(heroAbilities));
        for (const binding of heroAbilityList) {
          if (!binding || typeof binding.abilityId !== 'string') continue;
          // Metadata-only kits deliberately have no combat AbilityDef yet. Kit and
          // base-kit bindings must resolve in the player-only hero registry; the
          // shared registry may contain an enemy adaptation with the same id.
          // Basic/legacy bindings retain their shared-definition contract.
          const classBound = binding.kitId !== undefined || binding.baseKitId !== undefined;
          const hasCombatDefinition = classBound
            ? this.heroCombatAbilities.has(binding.abilityId)
            : this.heroCombatAbilities.has(binding.abilityId) || abilities.has(binding.abilityId);
          if (binding.combat !== false && !hasCombatDefinition) {
            errs.push(`hero binding '${binding.heroId}' references missing ability '${binding.abilityId}'`);
          }
          if (binding.kitId) {
            const kit = heroKitList.find((candidate) => candidate && typeof candidate === 'object' && candidate.id === binding.kitId);
            if (!kit) {
              errs.push(`hero binding '${binding.abilityId}' references missing kit '${binding.kitId}'`);
              continue;
            }
            if (!Array.isArray(kit.shortIds)) continue;
            const expected = new Map<string, string>([
              [kit.passiveId, 'passive'],
              [kit.shortIds[0], 'short'],
              [kit.shortIds[1], 'short'],
              [kit.ultimateId, 'ultimate'],
            ]);
            if (expected.get(binding.abilityId) !== binding.slot) {
              errs.push(`hero binding '${binding.abilityId}' has the wrong slot for kit '${kit.id}'`);
            }
            if (binding.heroClass && binding.heroClass !== kit.hero) {
              errs.push(`hero binding '${binding.abilityId}' has the wrong hero class for kit '${kit.id}'`);
            }
          }
        }
      }
      for (const kit of heroKitList) {
        if (!kit || typeof kit !== 'object' || !Array.isArray(kit.shortIds)) continue;
        const expected: Array<[string, string]> = [
          [kit.passiveId, 'passive'],
          [kit.shortIds[0], 'short'],
          [kit.shortIds[1], 'short'],
          [kit.ultimateId, 'ultimate'],
        ];
        for (const [abilityId, slot] of expected) {
          const binding = heroAbilityList.find((candidate) => candidate && typeof candidate === 'object'
            && candidate.kitId === kit.id && candidate.abilityId === abilityId);
          if (!binding) errs.push(`kit '${kit.id}' is missing binding '${abilityId}'`);
          else if (binding.slot !== slot) errs.push(`kit '${kit.id}' binding '${abilityId}' has slot '${binding.slot}', expected '${slot}'`);
        }
      }
      for (const actor of actors.all()) {
        if (!actor.hero || actor.hero.subclassId === undefined) continue;
        const kit = heroKitList.find((candidate) => candidate && typeof candidate === 'object'
          && candidate.id === actor.hero?.subclassId);
        if (!kit) errs.push(`actor '${actor.id}' references missing hero kit '${actor.hero.subclassId}'`);
        else if (kit.hero !== actor.hero.heroClass) errs.push(`actor '${actor.id}' hero class does not match kit '${kit.id}'`);
      }
      for (const registry of [abilities, this.heroCombatAbilities]) {
        // ability → statuses (target, caster, cleanse, consume, and summon buffs)
        errs.push(
          ...registry.checkRefs(
            (a) => [
              ...(a.appliesStatusIds ?? []),
              ...(a.selfStatusIds ?? []),
              ...(a.cleanseStatusIds ?? []),
              ...(a.removeStatusIds ?? []),
              ...(a.summonStatusIds ?? []),
              ...(a.heroPassive?.kind === 'thirdHitHolyProc' ? [a.heroPassive.selfStatusId] : []),
            ],
            statuses as unknown as Registry<{ id: string }>,
          ),
        );
        // ability → summoned actor definitions
        errs.push(
          ...registry.checkRefs(
            (a) => (a.summon ?? []).map((spec) => spec.defId),
            actors as unknown as Registry<{ id: string }>,
          ),
        );
        // ability → projectile motion/collision definition
        errs.push(
          ...registry.checkRefs(
            (a) => (a.attackType === 'projectile' && a.projectileId ? [a.projectileId] : []),
            projectiles as unknown as Registry<{ id: string }>,
          ),
        );
        // Rotation and fixed direct-hit sequences are internal ability references,
        // not entries in the player acquisition catalog.
        errs.push(
          ...registry.checkRefs(
            (a) => [...(a.rotationVariants ?? []), ...(a.directSequence ?? [])],
            registry as unknown as Registry<{ id: string }>,
          ),
        );
      }
      // owned skill → ability; synergy inputs/results → owned skills and ability
      errs.push(
        ...skills.checkRefs((s) => (s.abilityId ? [s.abilityId] : []), abilities as unknown as Registry<{ id: string }>),
      );
      errs.push(
        ...synergies.checkRefs((s) => s.inputs, skills as unknown as Registry<{ id: string }>),
      );
      errs.push(
        ...synergies.checkRefs((s) => [s.id], skills as unknown as Registry<{ id: string }>),
      );
      errs.push(
        ...synergies.checkRefs((s) => [s.resultAbilityId], abilities as unknown as Registry<{ id: string }>),
      );
      errs.push(...validateSkillSynergyGraph({ skills, synergies }));
      // offer catalog → owned-skill progression and prerequisite references
      errs.push(...validateAbilityCatalogGraph({ skills, abilityCatalog }));
      // actor → abilities
      errs.push(
        ...actors.checkRefs((a) => a.abilityIds ?? [], abilities as unknown as Registry<{ id: string }>),
      );
      // actor pattern AI → registered patterns (including recursive follow-up ids,
      // which are validated again from each pattern below).
      errs.push(
        ...actors.checkRefs((a) => a.ai?.patternIds ?? [], bossPatterns as unknown as Registry<{ id: string }>),
      );
      // actor assembly → skeleton, and socketed parts → sockets in that skeleton
      errs.push(
        ...actors.checkRefs(
          (a) => (a.assembly?.skeletonId ? [a.assembly.skeletonId] : []),
          skeletons as unknown as Registry<{ id: string }>,
        ),
      );
      for (const actor of actors.all()) {
        const assembly = actor.assembly;
        if (!assembly) continue;
        const skeleton = assembly.skeletonId ? skeletons.tryGet(assembly.skeletonId) : undefined;
        for (const part of assembly.parts) {
          if (!part.socketId) continue;
          if (!assembly.skeletonId) {
            errs.push(`actor '${actor.id}' assembly part '${part.id}' has socketId but no assembly.skeletonId`);
          } else if (skeleton && !skeleton.sockets.some((socket) => socket.id === part.socketId)) {
            errs.push(`actor '${actor.id}' assembly part '${part.id}' references missing socket '${part.socketId}'`);
          }
        }
      }
      // boss pattern → abilities (single-shot + every stage)
      errs.push(
        ...bossPatterns.checkRefs((p) => {
          const refs: string[] = [];
          if (p.abilityId) refs.push(p.abilityId);
          for (const st of p.stages ?? []) if (st.abilityId) refs.push(st.abilityId);
          return refs;
        }, abilities as unknown as Registry<{ id: string }>),
      );
      // boss pattern follow-up (decision chain) → boss patterns
      errs.push(
        ...bossPatterns.checkRefs((p) => collectAiFollowUpIds(p.ai?.followUp), bossPatterns as unknown as Registry<{ id: string }>),
      );
      // boss pattern → summon actor defs (minions / deployables / hazards)
      errs.push(
        ...bossPatterns.checkRefs((p) => {
          const refs: string[] = [];
          for (const sm of p.summon ?? []) refs.push(sm.defId);
          for (const st of p.stages ?? []) for (const sm of st.summon ?? []) refs.push(sm.defId);
          return refs;
        }, actors as unknown as Registry<{ id: string }>),
      );
      // actor summonBehavior.abilityId → abilities
      errs.push(
        ...actors.checkRefs((a) => (a.summonBehavior?.abilityId ? [a.summonBehavior.abilityId] : []), abilities as unknown as Registry<{ id: string }>),
      );
      // actor summonBehavior.statusId → statuses
      errs.push(
        ...actors.checkRefs((a) => (a.summonBehavior?.statusId ? [a.summonBehavior.statusId] : []), statuses as unknown as Registry<{ id: string }>),
      );
      // status → freeze status and explicit status-combo references
      errs.push(
        ...statuses.checkRefs((s) => [
          ...(s.freezeStatusId ? [s.freezeStatusId] : []),
          ...(s.reactions ?? []).flatMap((reaction) => [
            reaction.withStatusId,
            ...(reaction.removeStatusIds ?? []),
            ...(reaction.applyStatusIds ?? []),
          ]),
        ], statuses as unknown as Registry<{ id: string }>),
      );
      return errs;
    },
  };
}
