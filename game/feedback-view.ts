// Renderer-neutral combination of applied combat hits and hero activation cues.
// Both are transient presentation data; neither is written back to a session.

import type { CombatFeedbackView } from './combat-feedback.js';
import type { ViewState } from './view-state.js';

/**
 * Add a target-space activation effect when the hero feedback has a real target.
 * Self buffs already use the actor ring and do not need a duplicate overlay.
 */
export function feedbackEntries(view: ViewState): CombatFeedbackView[] {
  const entries: CombatFeedbackView[] = [...(view.combatFeedback ?? [])];
  const actors = [...view.actors, ...(view.groundMarkers ?? [])];
  for (const actor of view.actors) {
    const feedback = actor.heroFeedback;
    if (!feedback) continue;
    const target = feedback.targetId ? actors.find((candidate) => candidate.id === feedback.targetId) : undefined;
    const targetPos = feedback.targetPos ?? (target ? { x: target.x, y: target.y } : undefined);
    if (!targetPos) continue;
    if (feedback.targetId === actor.id && !feedback.targetPos) continue;
    entries.push({
      id: `activation_${actor.id}_${feedback.abilityId ?? 'basic'}`,
      eventKind: 'activation',
      sourceId: actor.id,
      targetId: feedback.targetId ?? actor.id,
      ...(feedback.abilityId ? { abilityId: feedback.abilityId } : {}),
      ...(feedback.kind ? { abilityKind: feedback.kind } : {}),
      lethal: false,
      x: targetPos.x,
      y: targetPos.y,
      ...(target?.z !== undefined ? { z: target.z } : {}),
      sourceX: actor.x,
      sourceY: actor.y,
      ...(actor.z !== undefined ? { sourceZ: actor.z } : {}),
      color: feedback.color,
      startedAtMs: 0,
      durationMs: 1,
      progress: Math.max(0, Math.min(1, feedback.progress)),
      remainingMs: 0,
    });
  }
  return entries;
}
