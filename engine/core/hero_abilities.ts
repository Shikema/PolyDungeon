// Hero-specific ability contracts and presentation state.
//
// This module deliberately contains no damage, cooldown balance or renderer objects.
// A HeroAbilityDefinition is a deterministic kit/scheduling description. `combat:
// false` marks a definition whose mechanics have not been implemented yet; such a
// definition may be planned by the scheduler but must never produce a combat cast.

import type { Vec2 } from './math.js';
import type { Actor } from '../sim/actor.js';
import type { DefinitionSet } from './definitions.js';

export const HERO_CLASS_IDS = ['warrior', 'rogue', 'mage', 'demonologist'] as const;
export type HeroClassId = (typeof HERO_CLASS_IDS)[number];

export const HERO_ABILITY_SLOTS = ['basic', 'passive', 'short', 'ultimate'] as const;
export type HeroAbilitySlot = (typeof HERO_ABILITY_SLOTS)[number];

export const HERO_ABILITY_TARGET_MODES = ['self', 'nearestEnemy', 'nearest', 'point'] as const;
export type HeroAbilityTargetMode = (typeof HERO_ABILITY_TARGET_MODES)[number];

export type HeroTriggerCondition =
  | 'always'
  | 'targetInRange'
  | 'hpBelow'
  | 'hpAbove'
  | 'targetHpBelow'
  | 'statusActive'
  | 'heroStatusActive'
  | 'heroDebuffActive'
  | 'statusCountAtLeast'
  | 'enemyCountAtLeast'
  | 'enemyCasting'
  | 'heroTargeted'
  | 'summonCount'
  | 'deadNearby'
  | 'moving'
  | 'notMoving'
  | 'dodgeActive'
  | 'aligned';

/**
 * Serializable automatic-cast condition. Simple conditions use `when`; composite
 * conditions use exactly one of `allOf` or `anyOf`. No condition grants input
 * controls or bypasses the normal ability cooldown.
 */
export interface HeroAbilityTrigger {
  when?: HeroTriggerCondition;
  allOf?: readonly HeroAbilityTrigger[];
  anyOf?: readonly HeroAbilityTrigger[];
  /** HP fraction for hpBelow/hpAbove/targetHpBelow, in 0..1. */
  threshold?: number;
  statusId?: string;
  /** Enemy/status/summon count for count-based conditions. */
  count?: number;
  /** Optional radius for nearby/enemy/dead/summon conditions. Absent means unlimited. */
  radius?: number;
  /** statusActive defaults to the selected enemy; self/hero conditions are explicit. */
  target?: 'self' | 'enemy';
  /** summonCount comparison; defaults to atLeast. */
  comparison?: 'atLeast' | 'atMost' | 'equal';
  /** Optional trigger-specific delay. Ability cooldown remains independently authoritative. */
  cooldownMs?: number;
}

export interface HeroAbilityFeedbackDef {
  /** Presentation-only ring color. Gameplay never reads this value. */
  color?: number;
  /** Presentation-only lifetime in milliseconds. */
  durationMs?: number;
}

/**
 * Metadata binding an ability description to a hero/subclass slot.
 *
 * `heroId` is retained for legacy actor-definition bindings. New kit content uses
 * `heroClass` and `kitId`; the runtime matches the actor's HeroAbilityComponent.
 * `combat: false` is an explicit boundary, not an implicit no-op ability.
 */
export interface HeroAbilityDefinition {
  heroId: string;
  abilityId: string;
  slot: HeroAbilitySlot;
  heroClass?: HeroClassId;
  kitId?: string;
  name?: string;
  /** Lower numbers run first; ties are resolved by slot order and ability id. */
  priority?: number;
  trigger?: HeroAbilityTrigger;
  targeting?: HeroAbilityTargetMode;
  range?: number;
  requireLineOfSight?: boolean;
  /** Stable mechanic key for design review; it is not an execution instruction. */
  mechanic?: string;
  /** Identifies the separate 1+2+1 base-class kit; absent for subclass/basic bindings. */
  baseKitId?: string;
  /** Serializable design details, including explicit user corrections. */
  details?: Record<string, unknown>;
  /** False means metadata-only; true/undefined permits a registered combat definition. */
  combat?: boolean;
  feedback?: HeroAbilityFeedbackDef;
}

/** Immutable subclass kit identity. The four ids are the 1+2+1 counting contract. */
export interface HeroKitDefinition {
  id: string;
  hero: HeroClassId;
  name: string;
  passiveId: string;
  shortIds: readonly [string, string];
  ultimateId: string;
}

/** Separate base-class 1+2+1 kit identity; never mixed into the subclass roster. */
export interface HeroBaseKitDefinition {
  id: string;
  hero: HeroClassId;
  name: string;
  passiveId: string;
  shortIds: readonly [string, string];
  ultimateId: string;
}

export const HERO_BASE_KIT_IDS = ['war_base', 'rog_base', 'mag_base', 'dem_base'] as const;
export type HeroBaseKitId = (typeof HERO_BASE_KIT_IDS)[number];

/** Serializable automatic-proc state. It is deliberately plain data for save/load. */
export interface HeroBaseKitState {
  comboTargetId?: string;
  comboHits: number;
  comboResetCastSerial?: number;
  arcaneCharges: number;
  chargeReady: boolean;
  reserveReady: boolean;
  reserveUntilMs?: number;
  reachReady: boolean;
  reachUntilMs?: number;
  basicSerial: number;
  basicHitCount: number;
  basicCastAbilityId?: string;
  basicCastTargetId?: string;
  basicTargetPool?: string[];
  /** Every target touched by the current direct basic cast, including dodged/immune hits. */
  basicCastTargetIds: string[];
  basicHitTargetIds: string[];
  /** Unconsumed runtime refund; the legacy game-loop mirror must not undo it. */
  basicCooldownRefundMs?: number;
  ironFrontCastSerial?: number;
  killChainTargetId?: string;
  killChainUntilMs?: number;
  killChainCastSerial?: number;
  counterTargetId?: string;
  counterUntilMs?: number;
}

/**
 * Optional ActorDef metadata used to opt an actor into the hero state machine.
 * An absent subclass means the base class, not a free subclass kit.
 */
export interface HeroActorDef {
  heroClass: HeroClassId;
  subclassId?: string;
}

/** Serializable, presentation-only record of the most recent hero activation. */
export interface HeroAbilityFeedbackState {
  abilityId: string;
  slot: HeroAbilitySlot;
  startedAtMs: number;
  durationMs: number;
  color: number;
  targetId?: string;
  targetPos?: Vec2;
}

/**
 * Optional actor component. Passive kit membership is derived from ownedSubclassIds;
 * short/ultimate membership is derived from the current subclass. Existing skillset
 * passives and global upgrades are not moved or deleted by the class-change boundary.
 */
export interface HeroAbilityComponent {
  heroClass?: HeroClassId;
  subclassId?: string;
  ownedSubclassIds?: string[];
  /** Explicit class-bound ids after a class change; absent derives from the current kit. */
  activeAbilityIds?: string[];
  /** Absolute trigger ready-at timestamps, keyed by ability id. */
  triggerCooldowns?: Record<string, number>;
  /** Future proc counters are plain serializable data, never renderer state. */
  proc?: Record<string, number>;
  /** Base-class-only proc state; absent for legacy saves and subclass loadouts. */
  baseKit?: HeroBaseKitState;
  lastActivation?: HeroAbilityFeedbackState;
}

/** The only live rotation order in this vertical slice; never World RNG. */
export const HERO_ELEMENT_ROTATION: readonly string[] = ['fire', 'ice', 'lightning', 'void'];
export const HERO_ELEMENT_ROTATION_PROC_KEY = 'elementRotationIndex';

/** Read a bounded rotation index; old saves without proc start at fire. */
export function heroElementRotationIndex(
  component: HeroAbilityComponent | undefined,
  length: number = HERO_ELEMENT_ROTATION.length,
): number {
  const raw = component?.proc?.[HERO_ELEMENT_ROTATION_PROC_KEY];
  const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
  const size = Number.isSafeInteger(length) && length > 0 ? length : HERO_ELEMENT_ROTATION.length;
  return ((value % size) + size) % size;
}

/** Normalize only the rotation field, preserving all other serializable proc data. */
export function normalizeHeroAbilityComponent(component: HeroAbilityComponent): void {
  const proc = component.proc as unknown;
  if (!proc || typeof proc !== 'object' || Array.isArray(proc)) return;
  const raw = (proc as Record<string, unknown>)[HERO_ELEMENT_ROTATION_PROC_KEY];
  if (raw === undefined) return;
  const value = Number(raw);
  component.proc![HERO_ELEMENT_ROTATION_PROC_KEY] = Number.isFinite(value)
    ? heroElementRotationIndex({ proc: { [HERO_ELEMENT_ROTATION_PROC_KEY]: value } })
    : 0;
}

export interface HeroAbilityFeedbackView extends HeroAbilityFeedbackState {
  /** 0 at activation, approaching 1 at the end of the feedback window. */
  progress: number;
  remainingMs: number;
}

export interface HeroAbilityAccess {
  binding: HeroAbilityDefinition;
  allowed: boolean;
  reason?: string;
}

export const HERO_ABILITY_DEFAULT_FEEDBACK_MS = 160;
export const HERO_ABILITY_DEFAULT_COLOR = 0x93c5fd;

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

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function createHeroAbilityComponent(hero: HeroActorDef): HeroAbilityComponent {
  const component: HeroAbilityComponent = {
    heroClass: hero.heroClass,
    ownedSubclassIds: [],
    activeAbilityIds: [],
    triggerCooldowns: {},
  };
  if (hero.subclassId !== undefined) {
    component.subclassId = hero.subclassId;
    component.ownedSubclassIds = [hero.subclassId];
  }
  return component;
}

export function heroKitById(
  defs: Pick<DefinitionSet, 'heroKits'>,
  kitId: string | undefined,
): HeroKitDefinition | undefined {
  return kitId === undefined ? undefined : defs.heroKits?.find((kit) => kit.id === kitId);
}

export function heroBaseKitById(
  defs: Pick<DefinitionSet, 'baseHeroKits'>,
  kitId: string | undefined,
): HeroBaseKitDefinition | undefined {
  return kitId === undefined ? undefined : defs.baseHeroKits?.find((kit) => kit.id === kitId);
}

export function heroBaseKitForClass(
  defs: Pick<DefinitionSet, 'baseHeroKits'>,
  heroClass: HeroClassId | undefined,
): HeroBaseKitDefinition | undefined {
  return defs.baseHeroKits?.find((kit) => kit.hero === heroClass);
}

export function baseKitIdForClass(heroClass: HeroClassId): HeroBaseKitId {
  const ids: Readonly<Record<HeroClassId, HeroBaseKitId>> = {
    warrior: 'war_base', rogue: 'rog_base', mage: 'mag_base', demonologist: 'dem_base',
  };
  return ids[heroClass];
}

/** Current class-bound short + ultimate ids, in deterministic kit order. */
export function heroActiveAbilityIds(
  actor: Actor,
  defs: Pick<DefinitionSet, 'heroKits'>,
): string[] {
  const component = actor.components.heroAbilities;
  if (!component?.subclassId) return [];
  if (component.activeAbilityIds && component.activeAbilityIds.length > 0) {
    return [...component.activeAbilityIds];
  }
  const kit = heroKitById(defs, component.subclassId);
  return kit ? [...kit.shortIds, kit.ultimateId] : [];
}

/** Base-only short/ultimate ids; subclass loadouts never inherit this list. */
export function heroBaseActiveAbilityIds(
  actor: Actor,
  defs: Pick<DefinitionSet, 'baseHeroKits'>,
): string[] {
  const component = actor.components.heroAbilities;
  if (!component?.heroClass || component.subclassId) return [];
  const kit = heroBaseKitForClass(defs, component.heroClass);
  return kit ? [...kit.shortIds, kit.ultimateId] : [];
}

/** Persistent kit passives survive subclass changes through ownedSubclassIds. */
export function heroPassiveIds(
  actor: Actor,
  defs: Pick<DefinitionSet, 'heroKits'>,
): string[] {
  const component = actor.components.heroAbilities;
  if (!component) return [];
  const owned = component.ownedSubclassIds?.length
    ? component.ownedSubclassIds
    : component.subclassId ? [component.subclassId] : [];
  return owned
    .map((kitId) => heroKitById(defs, kitId)?.passiveId)
    .filter((id): id is string => id !== undefined)
    .sort((a, b) => a.localeCompare(b));
}

/** Resolve a binding by hero class for new content, or actor def for legacy content. */
export function heroAbilityBindingForActor(
  defs: Pick<DefinitionSet, 'heroAbilities'>,
  actor: Actor,
  abilityId: string,
): HeroAbilityDefinition | undefined {
  const component = actor.components.heroAbilities;
  return defs.heroAbilities?.find((binding) => {
    if (binding.abilityId !== abilityId) return false;
    if (binding.heroClass) return binding.heroClass === component?.heroClass;
    return binding.heroId === actor.defId;
  });
}

/**
 * Hero kits are an additional allow-list boundary, not a replacement for the
 * existing actor/skill ownership checks. Passive and inactive class-bound abilities
 * cannot be manually activated; the scheduler only requests the current kit.
 */
export function heroAbilityAccess(
  defs: Pick<DefinitionSet, 'heroAbilities' | 'baseHeroKits'>,
  actor: Actor,
  abilityId: string,
): HeroAbilityAccess | undefined {
  const component = actor.components.heroAbilities;
  if (!component?.heroClass) return undefined;
  const binding = heroAbilityBindingForActor(defs, actor, abilityId);
  if (!binding) {
    // An actor may carry a broad allow-list of basic attacks. Do not let that list
    // become a way to use another hero class's class-bound ability.
    const otherClassBinding = defs.heroAbilities?.find((candidate) =>
      candidate.abilityId === abilityId && candidate.heroClass !== undefined
      && candidate.heroClass !== component.heroClass);
    if (otherClassBinding) {
      return { binding: otherClassBinding, allowed: false, reason: `ability '${abilityId}' belongs to another hero class` };
    }
    return undefined;
  }
  if (binding.slot === 'passive') {
    return { binding, allowed: false, reason: 'passive abilities are always-on and cannot be activated' };
  }
  if (binding.baseKitId) {
    const baseKit = heroBaseKitById(defs, binding.baseKitId);
    const baseIds = baseKit ? [baseKit.passiveId, ...baseKit.shortIds, baseKit.ultimateId] : [];
    if (component.subclassId || !baseKit || baseKit.hero !== component.heroClass || !baseIds.includes(abilityId)) {
      return { binding, allowed: false, reason: `ability '${abilityId}' is only active for its base-class loadout` };
    }
  }
  if (binding.kitId && binding.slot !== 'basic' && binding.kitId !== component.subclassId) {
    return { binding, allowed: false, reason: `ability '${abilityId}' is not in the current hero subclass` };
  }
  const progression = actor.components.heroProgression;
  if (progression && (binding.slot === 'short' || binding.slot === 'ultimate')
    && (progression.abilityLevels[abilityId] ?? 0) <= 0) {
    return { binding, allowed: false, reason: `ability '${abilityId}' is locked until its progression level` };
  }
  if (binding.combat === false) {
    return { binding, allowed: false, reason: 'combat mechanics are not implemented' };
  }
  return { binding, allowed: true };
}

function validateTrigger(value: unknown, path: string, errs: string[], depth = 0): void {
  if (depth > 8) {
    errs.push(`${path} exceeds the composite trigger depth limit`);
    return;
  }
  const trigger = record(value);
  if (!trigger) {
    errs.push(`${path} must be an object when present`);
    return;
  }
  const forms = [trigger.when !== undefined, trigger.allOf !== undefined, trigger.anyOf !== undefined]
    .filter(Boolean).length;
  if (forms !== 1) errs.push(`${path} must define exactly one of when, allOf or anyOf`);
  if (trigger.when !== undefined) {
    const conditions: readonly HeroTriggerCondition[] = [
      'always', 'targetInRange', 'hpBelow', 'hpAbove', 'targetHpBelow', 'statusActive',
      'heroStatusActive', 'heroDebuffActive', 'statusCountAtLeast', 'enemyCountAtLeast', 'enemyCasting',
      'heroTargeted', 'summonCount', 'deadNearby', 'moving', 'notMoving', 'dodgeActive', 'aligned',
    ];
    if (!conditions.includes(trigger.when as HeroTriggerCondition)) {
      errs.push(`${path}.when has unknown condition '${String(trigger.when)}'`);
    }
  }
  for (const key of ['allOf', 'anyOf'] as const) {
    const children = trigger[key];
    if (children === undefined) continue;
    if (!Array.isArray(children) || children.length === 0) {
      errs.push(`${path}.${key} must be a non-empty array`);
      continue;
    }
    children.forEach((child, index) => validateTrigger(child, `${path}.${key}[${index}]`, errs, depth + 1));
  }
  if (trigger.cooldownMs !== undefined && !nonNegative(trigger.cooldownMs)) {
    errs.push(`${path}.cooldownMs must be a finite number >= 0`);
  }
  if (trigger.threshold !== undefined
    && (!finite(trigger.threshold) || trigger.threshold < 0 || trigger.threshold > 1)) {
    errs.push(`${path}.threshold must be in 0..1 when present`);
  }
  if ((trigger.when === 'hpBelow' || trigger.when === 'hpAbove' || trigger.when === 'targetHpBelow')
    && trigger.threshold === undefined) {
    errs.push(`${path}.threshold is required for ${String(trigger.when)}`);
  }
  if ((trigger.when === 'statusActive' || trigger.when === 'heroStatusActive'
    || trigger.when === 'statusCountAtLeast') && !nonEmpty(trigger.statusId)) {
    errs.push(`${path}.statusId is required for ${String(trigger.when)}`);
  }
  if ((trigger.when === 'enemyCountAtLeast' || trigger.when === 'statusCountAtLeast'
    || trigger.when === 'summonCount') && (!Number.isInteger(trigger.count) || (trigger.count as number) < 0)) {
    errs.push(`${path}.count must be a non-negative integer for ${String(trigger.when)}`);
  }
  if (trigger.radius !== undefined && !nonNegative(trigger.radius)) {
    errs.push(`${path}.radius must be a finite number >= 0 when present`);
  }
  if (trigger.target !== undefined && trigger.target !== 'self' && trigger.target !== 'enemy') {
    errs.push(`${path}.target must be self or enemy when present`);
  }
  if (trigger.comparison !== undefined
    && trigger.comparison !== 'atLeast' && trigger.comparison !== 'atMost' && trigger.comparison !== 'equal') {
    errs.push(`${path}.comparison is invalid`);
  }
}

export function validateHeroAbilityDefinition(value: unknown): string[] {
  const errs: string[] = [];
  const d = record(value);
  if (!d) return ['expected object'];
  if (!nonEmpty(d.heroId)) errs.push('heroId must be a non-empty string');
  if (!nonEmpty(d.abilityId)) errs.push('abilityId must be a non-empty string');
  if (!HERO_ABILITY_SLOTS.includes(d.slot as HeroAbilitySlot)) {
    errs.push(`slot must be one of ${HERO_ABILITY_SLOTS.join(', ')}`);
  }
  if (d.heroClass !== undefined && !HERO_CLASS_IDS.includes(d.heroClass as HeroClassId)) {
    errs.push('heroClass is invalid');
  }
  if (d.kitId !== undefined && !nonEmpty(d.kitId)) errs.push('kitId must be a non-empty string when present');
  if (d.baseKitId !== undefined && !nonEmpty(d.baseKitId)) errs.push('baseKitId must be a non-empty string when present');
  if (d.name !== undefined && !nonEmpty(d.name)) errs.push('name must be a non-empty string when present');
  if (d.mechanic !== undefined && !nonEmpty(d.mechanic)) errs.push('mechanic must be a non-empty string when present');
  if (d.combat !== undefined && typeof d.combat !== 'boolean') errs.push('combat must be boolean when present');
  if (d.priority !== undefined && !finite(d.priority)) errs.push('priority must be finite when present');
  if (d.range !== undefined && !nonNegative(d.range)) errs.push('range must be a finite number >= 0 when present');
  if (d.targeting !== undefined && !HERO_ABILITY_TARGET_MODES.includes(d.targeting as HeroAbilityTargetMode)) {
    errs.push('targeting is invalid');
  }
  if (d.requireLineOfSight !== undefined && typeof d.requireLineOfSight !== 'boolean') {
    errs.push('requireLineOfSight must be boolean when present');
  }
  if (d.details !== undefined && !record(d.details)) errs.push('details must be an object when present');
  if (d.trigger !== undefined) validateTrigger(d.trigger, 'trigger', errs);
  if (d.feedback !== undefined) {
    const feedback = record(d.feedback);
    if (!feedback) {
      errs.push('feedback must be an object when present');
    } else {
      if (feedback.color !== undefined
        && (!Number.isInteger(feedback.color) || (feedback.color as number) < 0 || (feedback.color as number) > 0xffffff)) {
        errs.push('feedback.color must be a 24-bit integer when present');
      }
      if (feedback.durationMs !== undefined && (!finite(feedback.durationMs) || feedback.durationMs <= 0)) {
        errs.push('feedback.durationMs must be a positive finite number when present');
      }
    }
  }
  return errs;
}

export function validateHeroAbilityDefinitions(values: readonly HeroAbilityDefinition[]): string[] {
  const errs: string[] = [];
  if (!Array.isArray(values)) return ['expected an array of hero ability bindings'];
  const ids = new Set<string>();
  values.forEach((value, index) => {
    errs.push(...validateHeroAbilityDefinition(value).map((error) => `definitions[${index}]: ${error}`));
    if (!record(value)) return;
    const key = `${value.heroClass ?? value.heroId}:${value.abilityId}`;
    if (ids.has(key)) errs.push(`definitions[${index}]: duplicate hero/ability binding '${key}'`);
    ids.add(key);
  });
  return errs;
}

export function validateHeroBaseKitDefinitions(values: readonly HeroBaseKitDefinition[]): string[] {
  if (!Array.isArray(values)) return ['expected an array of base hero kits'];
  const errs: string[] = [];
  const ids = new Set<string>();
  const heroes = new Set<HeroClassId>();
  values.forEach((kit, index) => {
    if (!record(kit)) {
      errs.push(`baseKits[${index}] must be an object`);
      return;
    }
    if (!HERO_BASE_KIT_IDS.includes(kit.id as HeroBaseKitId)) errs.push(`baseKits[${index}].id is invalid`);
    if (ids.has(kit.id)) errs.push(`baseKits[${index}].id duplicates '${kit.id}'`);
    ids.add(kit.id);
    if (!HERO_CLASS_IDS.includes(kit.hero)) errs.push(`baseKits[${index}].hero is invalid`);
    else if (heroes.has(kit.hero)) errs.push(`baseKits[${index}].hero duplicates '${kit.hero}'`);
    else heroes.add(kit.hero);
    if (!nonEmpty(kit.name)) errs.push(`baseKits[${index}].name must be a non-empty string`);
    const shortIds = Array.isArray(kit.shortIds) ? kit.shortIds : [];
    const abilityIds = [kit.passiveId, ...shortIds, kit.ultimateId];
    if (!nonEmpty(kit.passiveId) || !Array.isArray(kit.shortIds) || kit.shortIds.length !== 2 || !nonEmpty(kit.ultimateId)
      || abilityIds.some((id) => !nonEmpty(id)) || new Set(abilityIds).size !== 4) {
      errs.push(`baseKits[${index}] must contain four distinct 1+2+1 ability ids`);
    }
  });
  return errs;
}

export function validateHeroKitDefinitions(values: readonly HeroKitDefinition[]): string[] {
  const errs: string[] = [];
  if (!Array.isArray(values)) return ['expected an array of hero kits'];
  const kitIds = new Set<string>();
  const abilityIds = new Set<string>();
  values.forEach((kit, index) => {
    const path = `kits[${index}]`;
    if (!record(kit)) {
      errs.push(`${path} must be an object`);
      return;
    }
    if (!nonEmpty(kit.id)) errs.push(`${path}.id must be a non-empty string`);
    if (kitIds.has(kit.id)) errs.push(`${path}.id duplicates '${kit.id}'`);
    kitIds.add(kit.id);
    if (!HERO_CLASS_IDS.includes(kit.hero)) errs.push(`${path}.hero is invalid`);
    if (!nonEmpty(kit.name)) errs.push(`${path}.name must be a non-empty string`);
    if (!Array.isArray(kit.shortIds) || kit.shortIds.length !== 2) {
      errs.push(`${path}.shortIds must contain exactly two abilities`);
    }
    const ids = [kit.passiveId, ...(Array.isArray(kit.shortIds) ? kit.shortIds : []), kit.ultimateId];
    if (ids.some((id) => !nonEmpty(id))) errs.push(`${path} contains an empty ability id`);
    if (new Set(ids).size !== 4) errs.push(`${path} must contain four distinct ability ids`);
    for (const id of ids) {
      if (abilityIds.has(id)) errs.push(`${path} duplicates ability id '${id}' across kits`);
      abilityIds.add(id);
    }
  });
  return errs;
}

/** Read-only, time-bounded view of the last activation; never mutates actor state. */
export function heroAbilityFeedbackView(
  state: HeroAbilityFeedbackState | undefined,
  nowMs: number,
): HeroAbilityFeedbackView | undefined {
  if (!state || !Number.isFinite(nowMs) || !Number.isFinite(state.startedAtMs)
    || !Number.isFinite(state.durationMs) || state.durationMs <= 0) return undefined;
  const elapsedMs = nowMs - state.startedAtMs;
  if (elapsedMs < 0 || elapsedMs >= state.durationMs) return undefined;
  return {
    ...state,
    ...(state.targetPos ? { targetPos: { ...state.targetPos } } : {}),
    progress: elapsedMs / state.durationMs,
    remainingMs: Math.max(0, state.durationMs - elapsedMs),
  };
}
