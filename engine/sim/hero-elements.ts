// Deterministic elemental ability variants for the bounded Mage vertical slice.
// Rotation is actor-owned serializable data. It never reads or advances World RNG.

import type { Actor } from './actor.js';
import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import type { Element } from '../core/types.js';
import { resolveSkillAbilityDef } from '../core/skillset.js';
import { resolveBaseKitBasicAbility } from './base-kit-rules.js';
import {
  HERO_ELEMENT_ROTATION,
  HERO_ELEMENT_ROTATION_PROC_KEY,
  heroAbilityBindingForActor,
  heroElementRotationIndex,
} from '../core/hero_abilities.js';

/** Identify the registry that actually supplied an actor's ability definition. */
export function abilityRegistryForActor(
  defs: DefinitionSet,
  actor: Actor,
  abilityId: string,
): 'hero' | 'abilities' {
  const binding = heroAbilityBindingForActor(defs, actor, abilityId);
  // Kit/base-kit bindings are player-owned content. Never fall back to the
  // shared registry when their player definition is absent: that registry also
  // contains enemy adaptations with the same ids. Basic/legacy bindings keep
  // their existing shared-definition behavior.
  if (binding && (binding.kitId || binding.baseKitId)) return 'hero';
  return binding && binding.combat !== false && defs.heroCombatAbilities.has(abilityId)
    ? 'hero'
    : 'abilities';
}

/** Player combat definitions are namespaced from enemy adaptations by registry. */
function resolveBaseAbility(defs: DefinitionSet, actor: Actor, abilityId: string): AbilityDef | undefined {
  if (abilityRegistryForActor(defs, actor, abilityId) === 'hero') {
    return defs.heroCombatAbilities.tryGet(abilityId);
  }
  return resolveSkillAbilityDef(defs, actor, abilityId);
}

export interface HeroElementRotationChoice {
  index: number;
  element: Element;
  variant: AbilityDef;
}

/** Resolve the current (or an explicitly frozen) rotation variant without mutating state. */
export function heroElementRotationChoice(
  defs: DefinitionSet,
  actor: Actor,
  abilityId: string,
  frozenElement?: Element,
): HeroElementRotationChoice | undefined {
  const base = resolveBaseAbility(defs, actor, abilityId);
  if (!base?.rotationVariants?.length) return undefined;
  let index = heroElementRotationIndex(actor.components.heroAbilities, base.rotationVariants.length);
  if (frozenElement !== undefined) {
    const frozenIndex = HERO_ELEMENT_ROTATION.indexOf(frozenElement);
    if (frozenIndex >= 0 && frozenIndex < base.rotationVariants.length) index = frozenIndex;
  }
  const variant = abilityRegistryForActor(defs, actor, abilityId) === 'hero'
    ? defs.heroCombatAbilities.tryGet(base.rotationVariants[index])
    : defs.abilities.tryGet(base.rotationVariants[index]);
  if (!variant) return undefined;
  return {
    index,
    element: (variant.element ?? HERO_ELEMENT_ROTATION[index]) as Element,
    variant,
  };
}

/**
 * Resolve an ability for activation while retaining the base id for access,
 * ownership and cooldowns. Variant definitions are internal content and may have
 * autoCast:false; the base definition remains the automatic-cast authority.
 */
export function resolveHeroAbilityDef(
  defs: DefinitionSet,
  actor: Actor,
  abilityId: string,
  frozenElement?: Element,
): AbilityDef | undefined {
  const base = resolveBaseAbility(defs, actor, abilityId);
  if (!base) return undefined;
  const choice = heroElementRotationChoice(defs, actor, abilityId, frozenElement);
  const resolved = choice ? {
    ...base,
    ...choice.variant,
    id: base.id,
    autoCast: base.autoCast,
    cooldownMs: base.cooldownMs,
    castTimeMs: base.castTimeMs,
    rotation: base.rotation,
    rotationVariants: base.rotationVariants,
    directSequence: base.directSequence,
  } : base;
  return resolveBaseKitBasicAbility(actor, abilityId, resolved);
}

/** Advance only after an accepted automatic cast of a rotation-enabled ability. */
export function advanceHeroElementRotation(
  actor: Actor,
  defs: DefinitionSet,
  abilityId: string,
): boolean {
  const component = actor.components.heroAbilities;
  const base = resolveBaseAbility(defs, actor, abilityId);
  if (!component || base?.rotation !== 'four-elements') return false;
  const length = base.rotationVariants?.length || HERO_ELEMENT_ROTATION.length;
  component.proc ??= {};
  component.proc[HERO_ELEMENT_ROTATION_PROC_KEY] = (heroElementRotationIndex(component, length) + 1) % length;
  return true;
}
