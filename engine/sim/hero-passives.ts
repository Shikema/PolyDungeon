// Serializable, deterministic hero-passive rules.
//
// Passive definitions live beside player combat definitions, while ownership remains
// on HeroAbilityComponent/HeroProgressionComponent. This module contains pure modifier
// math plus small post-hit event collection; it never reads World RNG and never creates
// an input action. The combat pipeline calls the post-hit collector only after apply.

import type { Actor } from './actor.js';
import { isAlive } from './actor.js';
import type { DefinitionSet, HeroPassiveRule } from '../core/definitions.js';
import type { DamageEvent } from '../core/events.js';
import { damageEvent, statusApplyEvent, type CombatEvent } from '../core/events.js';
import {
  heroAbilityBindingForActor,
  heroPassiveIds,
} from '../core/hero_abilities.js';
import { abilityRegistryForActor } from './hero-elements.js';

const PASSIVE_PROC_PREFIX = 'heroPassive:';
const HEALING_PREFIX = 'heroHeal:';
const ENCOUNTER_PREFIX = 'heroEncounter:';

/** Stable serializable key for an ability's once-per-encounter activation guard. */
export function heroEncounterKey(abilityId: string): string {
  return `${ENCOUNTER_PREFIX}${abilityId}`;
}

/** True after an accepted activation until an existing encounter boundary resets it. */
export function heroEncounterLimitReached(actor: Actor, abilityId: string): boolean {
  const value = actor.components.heroAbilities?.proc?.[heroEncounterKey(abilityId)];
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Mark an accepted activation without using wall-clock time or a cooldown substitute. */
export function markHeroEncounterUsed(actor: Actor, abilityId: string): void {
  const component = actor.components.heroAbilities ?? (actor.components.heroAbilities = {});
  component.proc ??= {};
  component.proc[heroEncounterKey(abilityId)] = 1;
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function procKey(passiveId: string, suffix: string): string {
  return `${PASSIVE_PROC_PREFIX}${passiveId}:${suffix}`;
}

function healingKey(capKey: string): string {
  return `${HEALING_PREFIX}${capKey}`;
}

function procNumber(actor: Actor, key: string): number {
  const value = finiteNumber(actor.components.heroAbilities?.proc?.[key]);
  return Math.max(0, Math.floor(value));
}

function setProcNumber(actor: Actor, key: string, value: number): void {
  const component = actor.components.heroAbilities ?? (actor.components.heroAbilities = {});
  component.proc ??= {};
  component.proc[key] = Math.max(0, Math.floor(value));
}

/** Clear only per-encounter passive/healing budgets and activation guards, never ownership or cooldowns. */
export function resetHeroEncounterState(actor: Actor): void {
  const proc = actor.components.heroAbilities?.proc;
  if (!proc) return;
  for (const key of Object.keys(proc)) {
    if (key.startsWith(PASSIVE_PROC_PREFIX) || key.startsWith(HEALING_PREFIX) || key.startsWith(ENCOUNTER_PREFIX)) {
      delete proc[key];
    }
  }
}

function healingNumber(actor: Actor | undefined, key: string): number {
  return actor ? Math.max(0, finiteNumber(actor.components.heroAbilities?.proc?.[key])) : 0;
}

export function heroHealingSpent(actor: Actor | undefined, capKey: string): number {
  return healingNumber(actor, healingKey(capKey));
}

export function setHeroHealingSpent(actor: Actor, capKey: string, amount: number): void {
  const component = actor.components.heroAbilities ?? (actor.components.heroAbilities = {});
  component.proc ??= {};
  component.proc[healingKey(capKey)] = Math.max(0, finiteNumber(amount));
}

interface OwnedPassive {
  id: string;
  rule: HeroPassiveRule;
}

function ownedPassives(actor: Actor, defs: DefinitionSet): OwnedPassive[] {
  const progression = actor.components.heroProgression;
  const result: OwnedPassive[] = [];
  for (const id of heroPassiveIds(actor, defs)) {
    // A progression component is the ownership/level authority for new saves. Old
    // snapshots without it retain their explicitly owned kit at its base rule.
    if (progression && (progression.abilityLevels[id] ?? 0) <= 0) continue;
    const definition = abilityRegistryForActor(defs, actor, id) === 'hero'
      ? defs.heroCombatAbilities.tryGet(id)
      : defs.abilities.tryGet(id);
    if (definition?.heroPassive) result.push({ id, rule: definition.heroPassive });
  }
  return result;
}

export interface HeroPassiveDamageContext {
  projectileId?: string;
  projectileDistance?: number;
}

/** Pure outgoing-damage multiplier for owned persistent passives. */
export function heroPassiveDamageDealtMultiplier(
  source: Actor,
  defs: DefinitionSet | undefined,
  context: HeroPassiveDamageContext = {},
): number {
  if (!defs) return 1;
  let multiplier = 1;
  const hpRatio = source.maxHp > 0 ? clamp01(source.hp / source.maxHp) : 0;
  for (const { rule } of ownedPassives(source, defs)) {
    if (rule.kind === 'lowHpDamage') {
      multiplier *= 1 + rule.maxBonus * (1 - hpRatio);
    } else if (rule.kind === 'distanceProjectileDamage' && context.projectileId !== undefined) {
      const distance = finiteNumber(context.projectileDistance, 0);
      const span = rule.fullBonusDistance - rule.startDistance;
      const progress = span > 1e-9
        ? clamp01((distance - rule.startDistance) / span)
        : distance >= rule.fullBonusDistance ? 1 : 0;
      multiplier *= 1 + rule.maxBonus * progress;
    }
  }
  return multiplier;
}

/** Pure incoming-damage multiplier; stationary stance is reduction, never immunity. */
export function heroPassiveDamageTakenMultiplier(source: Actor, defs: DefinitionSet | undefined): number {
  if (!defs) return 1;
  const stationary = Math.hypot(source.vel.x, source.vel.y) <= 1e-6;
  if (!stationary) return 1;
  let multiplier = 1;
  for (const { rule } of ownedPassives(source, defs)) {
    if (rule.kind === 'stationaryDamageReduction') multiplier *= 1 - rule.maxReduction;
  }
  return multiplier;
}

/**
 * Collect post-hit passive events and advance only serializable proc counters.
 * The caller invokes this after a successful damage apply; returned events go back
 * through the same pipeline. The proc ability id is deliberately not a basic binding,
 * so its own damage cannot recursively advance the counter.
 */
export function collectHeroPassiveProcEvents(
  actor: Actor,
  target: Actor,
  event: DamageEvent,
  defs: DefinitionSet | undefined,
): CombatEvent[] {
  if (!defs || event.abilityId === undefined) return [];
  const binding = heroAbilityBindingForActor(defs, actor, event.abilityId);
  if (binding?.slot !== 'basic') return [];
  const events: CombatEvent[] = [];
  for (const { id, rule } of ownedPassives(actor, defs)) {
    if (rule.kind !== 'thirdHitHolyProc') continue;
    const hitsKey = procKey(id, 'hits');
    const procsKey = procKey(id, 'procs');
    const hits = procNumber(actor, hitsKey) + 1;
    setProcNumber(actor, hitsKey, hits);
    if (hits % rule.every !== 0) continue;
    const previousProcs = procNumber(actor, procsKey);
    if (rule.maxProcs !== undefined && previousProcs >= rule.maxProcs) continue;
    setProcNumber(actor, procsKey, previousProcs + 1);
    if (rule.amount > 0 && isAlive(target)) {
      events.push(damageEvent({
        sourceId: actor.id,
        targetId: target.id,
        damageType: 'holy',
        amount: rule.amount,
        abilityId: `${id}_proc`,
      }));
    }
    // Refresh blessed after the proc hit, so the newly granted buff cannot
    // retroactively change the deterministic proc amount.
    events.push(statusApplyEvent({
      sourceId: actor.id,
      targetId: actor.id,
      statusId: rule.selfStatusId,
      abilityId: id,
    }));
  }
  return events;
}
