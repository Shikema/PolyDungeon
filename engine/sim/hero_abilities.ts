// Runtime bridge for hero ability feedback.
// Activation stays in `requestAbility`/`requestAutoCast`; this module only records
// serializable presentation metadata after a cast has actually been accepted.

import {
  HERO_ABILITY_DEFAULT_COLOR,
  HERO_ABILITY_DEFAULT_FEEDBACK_MS,
  heroAbilityFeedbackView,
  type HeroAbilityComponent,
  type HeroAbilityDefinition,
  type HeroAbilityFeedbackState,
} from '../core/hero_abilities.js';
import type { AbilityActivationResult } from './abilities.js';
import type { Actor } from './actor.js';
import type { DefinitionSet } from '../core/definitions.js';
import { heroAbilityBindingForActor } from '../core/hero_abilities.js';

export {
  createHeroAbilityComponent,
  heroActiveAbilityIds,
  heroPassiveIds,
  heroAbilityAccess,
} from '../core/hero_abilities.js';

/** Resolve a binding by hero class or the legacy actor definition, never by runtime id. */
export function heroAbilityDefinitionForActor(
  defs: DefinitionSet,
  actor: Actor,
  abilityId: string,
): HeroAbilityDefinition | undefined {
  return heroAbilityBindingForActor(defs, actor, abilityId);
}

/** Record feedback only for an accepted event. Invalid/missing times are ignored. */
export function recordHeroAbilityFeedback(
  component: HeroAbilityComponent,
  result: AbilityActivationResult,
  definition: HeroAbilityDefinition | undefined,
  nowMs: number,
): HeroAbilityFeedbackState | undefined {
  if (!definition || !result.accepted || !Number.isFinite(nowMs)) return undefined;
  const durationMs = definition.feedback?.durationMs ?? HERO_ABILITY_DEFAULT_FEEDBACK_MS;
  const state: HeroAbilityFeedbackState = {
    abilityId: result.abilityId,
    slot: definition.slot,
    startedAtMs: nowMs,
    durationMs,
    color: definition.feedback?.color ?? HERO_ABILITY_DEFAULT_COLOR,
    ...(result.cast?.targetId ? { targetId: result.cast.targetId } : {}),
    ...(result.cast?.targetPos ? { targetPos: { ...result.cast.targetPos } } : {}),
  };
  component.lastActivation = state;
  return state;
}

export function currentHeroAbilityFeedback(
  component: HeroAbilityComponent | undefined,
  nowMs: number,
) {
  return heroAbilityFeedbackView(component?.lastActivation, nowMs);
}
