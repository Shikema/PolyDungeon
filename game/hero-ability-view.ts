// Adapts serializable hero feedback to the existing data-only actor view.
// No Three.js or Canvas objects are created here.
import type { Actor } from '../engine/sim/actor.js';
import type { AbilityDef, DefinitionSet } from '../engine/core/definitions.js';
import { currentHeroAbilityFeedback } from '../engine/sim/hero_abilities.js';
import { resolveHeroAbilityDef } from '../engine/sim/hero-elements.js';
import type { ViewActor } from './view-state.js';

function visualKind(ability: AbilityDef | undefined): NonNullable<ViewActor['heroFeedback']>['kind'] {
  if (!ability) return 'basic';
  if (ability.healAmount || ability.cleanseStatusIds?.length || ability.selfStatusIds?.length) return 'support';
  if (ability.summon?.length) return 'summon';
  if (ability.pull || ability.appliesStatusIds?.some((id) => ['rooted', 'frozen', 'taunted', 'webbed', 'stunned'].includes(id))) return 'control';
  if (ability.attackType === 'projectile') return 'projectile';
  if ((ability.areaRadius ?? 0) > 0 || ability.targeting === 'point' || ability.areaOrigin === 'caster') return 'area';
  if (ability.attackType === 'melee') return 'melee';
  return 'basic';
}

function visualColor(ability: AbilityDef | undefined, fallback: number): number {
  if (!ability) return fallback;
  const kind = visualKind(ability);
  if (kind === 'support') return 0x4ade80;
  if (kind === 'summon') return 0xc084fc;
  if (kind === 'control') return 0x38bdf8;
  if (ability.element === 'ice') return 0x67e8f9;
  if (ability.element === 'fire') return 0xf97316;
  if (ability.element === 'lightning') return 0xfde047;
  if (ability.element === 'void' || ability.damageType === 'cursed') return 0xa855f7;
  if (ability.damageType === 'physical') return 0xef4444;
  if (ability.damageType === 'magical') return 0x38bdf8;
  return fallback;
}

export function applyHeroAbilityFeedback(
  viewActor: ViewActor,
  actor: Actor,
  nowMs: number,
  defs?: DefinitionSet,
): void {
  const feedback = currentHeroAbilityFeedback(actor.components.heroAbilities, nowMs);
  if (!feedback) {
    delete viewActor.heroFeedback;
    return;
  }
  const ability = defs
    ? resolveHeroAbilityDef(defs, actor, feedback.abilityId) ?? defs.abilities.tryGet(feedback.abilityId)
    : undefined;
  viewActor.heroFeedback = {
    color: visualColor(ability, feedback.color),
    progress: feedback.progress,
    ...(defs ? {
      abilityId: feedback.abilityId,
      animationId: ability?.animationId ?? feedback.abilityId,
      kind: visualKind(ability),
      ...(feedback.targetId ? { targetId: feedback.targetId } : {}),
      ...(feedback.targetPos ? { targetPos: { ...feedback.targetPos } } : {}),
    } : {}),
  };
  viewActor.pulse = Math.max(viewActor.pulse ?? 0, Math.sin(feedback.progress * Math.PI) * 0.35);
}
