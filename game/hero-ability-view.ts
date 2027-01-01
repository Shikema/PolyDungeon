// Adapts serializable hero feedback to the existing data-only actor view.
// No Three.js or Canvas objects are created here.
import type { Actor } from '../engine/sim/actor.js';
import { currentHeroAbilityFeedback } from '../engine/sim/hero_abilities.js';
import type { ViewActor } from './view-state.js';

export function applyHeroAbilityFeedback(viewActor: ViewActor, actor: Actor, nowMs: number): void {
  const feedback = currentHeroAbilityFeedback(actor.components.heroAbilities, nowMs);
  if (!feedback) {
    delete viewActor.heroFeedback;
    return;
  }
  viewActor.heroFeedback = { color: feedback.color, progress: feedback.progress };
  viewActor.pulse = Math.max(viewActor.pulse ?? 0, Math.sin(feedback.progress * Math.PI) * 0.35);
}
