// Pure/base-state rules for modifying the four existing basic attacks.
// This module has no ability-request or projectile imports, so it is safe to use
// from both ability resolution and the automatic base-kit scheduler.

import type { AbilityDef } from '../core/definitions.js';
import type { HeroBaseKitState } from '../core/hero_abilities.js';
import type { HeroClassId } from '../core/hero_abilities.js';
import type { Actor } from './actor.js';
import { HERO_BASE_KIT_BALANCE } from '../core/base-kit-balance.js';

const BASIC_BY_CLASS: Readonly<Record<HeroClassId, string>> = {
  warrior: 'war_basic_cleave',
  rogue: 'rog_basic_dual_slash',
  mage: 'mag_basic_arcane_bolt',
  demonologist: 'dem_basic_demon_claw',
};

export function isBaseKitLoadout(actor: Actor): boolean {
  const hero = actor.components.heroAbilities;
  return hero?.heroClass !== undefined && hero.subclassId === undefined;
}

export function baseKitState(actor: Actor, create = false): HeroBaseKitState | undefined {
  const hero = actor.components.heroAbilities;
  if (!hero) return undefined;
  if (!hero.baseKit && create) {
    hero.baseKit = {
      comboHits: 0,
      arcaneCharges: 0,
      chargeReady: false,
      reserveReady: false,
      reachReady: false,
      basicSerial: 0,
      basicHitCount: 0,
      basicCastTargetIds: [],
      basicHitTargetIds: [],
    };
  }
  const state = hero.baseKit;
  if (state && create) {
    // Old saves may contain only a subset of the original proc fields.
    state.comboHits ??= 0;
    state.arcaneCharges ??= 0;
    state.chargeReady ??= false;
    state.reserveReady ??= false;
    state.reachReady ??= false;
    state.basicSerial ??= 0;
    state.basicHitCount ??= 0;
    state.basicCastTargetIds ??= [];
    state.basicHitTargetIds ??= [];
  }
  return state;
}

export function hasBaseKitStatus(actor: Actor, statusId: string): boolean {
  return (actor.components.statuses ?? []).some((status) => status.statusId === statusId && status.remainingMs > 0);
}

export function basicAbilityForClass(actor: Actor): string | undefined {
  const heroClass = actor.components.heroAbilities?.heroClass;
  return heroClass ? BASIC_BY_CLASS[heroClass] : undefined;
}

/** Mark a runtime cooldown refund for the legacy remaining-time mirror adapter. */
export function noteBasicCooldownRefund(actor: Actor, amountMs: number): void {
  if (!(amountMs > 0)) return;
  const state = baseKitState(actor, true)!;
  state.basicCooldownRefundMs = (state.basicCooldownRefundMs ?? 0) + amountMs;
}

/** Consume one refund marker when the game loop synchronizes its legacy mirror. */
export function consumeBasicCooldownRefund(actor: Actor): boolean {
  const state = baseKitState(actor);
  if (!state?.basicCooldownRefundMs) return false;
  delete state.basicCooldownRefundMs;
  return true;
}

/** A newly started basic cast owns a fresh cooldown, not an older refund marker. */
export function clearBasicCooldownRefund(actor: Actor): void {
  const state = baseKitState(actor);
  if (state) delete state.basicCooldownRefundMs;
}

/** Resolve a basic attack with only the active base-kit modifier applied. */
export function resolveBaseKitBasicAbility(
  actor: Actor,
  abilityId: string,
  base: AbilityDef,
): AbilityDef {
  if (!isBaseKitLoadout(actor) || basicAbilityForClass(actor) !== abilityId) return base;
  const state = baseKitState(actor);
  if (abilityId === 'war_basic_cleave') {
    let resolved = base;
    if (state?.reachReady && hasBaseKitStatus(actor, 'war_base_reach')) {
      resolved = {
        ...resolved,
        range: (resolved.range ?? 0) + HERO_BASE_KIT_BALANCE.warrior.reachRangeBonus,
        ...(resolved.areaRadius !== undefined
          ? { areaRadius: resolved.areaRadius + HERO_BASE_KIT_BALANCE.warrior.reachRangeBonus }
          : {}),
      };
    }
    if (hasBaseKitStatus(actor, 'war_base_iron_front')) {
      resolved = {
        ...resolved,
        cooldownMs: (resolved.cooldownMs ?? 0) * HERO_BASE_KIT_BALANCE.warrior.ironFrontCooldownMultiplier,
      };
    }
    return resolved;
  }
  if (abilityId === 'rog_basic_dual_slash' && hasBaseKitStatus(actor, 'rog_base_flurry')) {
    return {
      ...base,
      hits: (base.hits ?? 1) + HERO_BASE_KIT_BALANCE.rogue.flurryExtraHit,
      cooldownMs: (base.cooldownMs ?? 0) * HERO_BASE_KIT_BALANCE.rogue.flurryCooldownMultiplier,
    };
  }
  if (abilityId === 'mag_basic_arcane_bolt' && state?.reserveReady && hasBaseKitStatus(actor, 'mag_base_reserve')) {
    return {
      ...base,
      cooldownMs: (base.cooldownMs ?? 0) * HERO_BASE_KIT_BALANCE.mage.reserveCooldownMultiplier,
    };
  }
  if (abilityId === 'dem_basic_demon_claw' && hasBaseKitStatus(actor, 'dem_base_chaos')) {
    return {
      ...base,
      areaRadius: HERO_BASE_KIT_BALANCE.demonologist.chaosRange,
      areaOrigin: 'caster',
      arcDeg: HERO_BASE_KIT_BALANCE.demonologist.chaosArcDeg,
      appliesStatusIds: [...(base.appliesStatusIds ?? []), 'dem_base_fear'],
      cooldownMs: (base.cooldownMs ?? 0) * HERO_BASE_KIT_BALANCE.demonologist.chaosCooldownMultiplier,
    };
  }
  return base;
}

/** Snapshot basic-cast identity before instant hits enter the combat pipeline. */
export function noteBaseKitBasicCast(
  actor: Actor,
  abilityId: string,
  targetId: string | undefined,
  targetPool: readonly string[] | undefined,
): void {
  if (!isBaseKitLoadout(actor) || basicAbilityForClass(actor) !== abilityId) return;
  const state = baseKitState(actor, true)!;
  state.basicSerial += 1;
  state.basicHitCount = 0;
  state.basicCastAbilityId = abilityId;
  state.basicCastTargetId = targetId;
  clearBasicCooldownRefund(actor);
  state.basicTargetPool = targetPool ? [...targetPool] : undefined;
  state.basicCastTargetIds = [];
  state.basicHitTargetIds = [];
  delete state.ironFrontCastSerial;
  delete state.killChainCastSerial;
  if (abilityId === 'war_basic_cleave') state.reachReady = false;
  if (abilityId === 'mag_basic_arcane_bolt') state.reserveReady = false;
}

export function resetBaseKitState(actor: Actor): void {
  if (actor.components.heroAbilities) delete actor.components.heroAbilities.baseKit;
}
