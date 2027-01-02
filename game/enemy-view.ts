// Scene-to-view adapter for enemy readability and animation.
// This module translates live controller state; it never changes simulation state.

import { activeAttacks, patternBeats, type BossController } from '../engine/sim/boss.js';
import type { Actor } from '../engine/sim/actor.js';
import type { DefinitionSet } from '../engine/core/definitions.js';
import { enemyPresentation } from './enemy-presentation.js';
import type { ViewActor } from './view-state.js';

export interface EnemyViewPresentationOptions {
  controller?: BossController;
  /** Arena fights can be dormant; dormant actors still show their authored kit. */
  armed?: boolean;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** Attach ability sigils, locomotion and the current pattern cast to a ViewActor. */
export function applyEnemyViewPresentation(
  viewActor: ViewActor,
  actor: Actor,
  defs: DefinitionSet,
  options: EnemyViewPresentationOptions = {},
): void {
  const controller = options.controller;
  const attacks = options.armed === false || !controller ? [] : activeAttacks(controller);
  const attack = attacks.find((candidate) => candidate.stage !== 'recovery') ?? attacks[0];
  const pattern = attack ? defs.bossPatterns.tryGet(attack.patternId) : undefined;
  const beat = pattern && attack
    ? patternBeats(pattern)[Math.max(0, Math.min(patternBeats(pattern).length - 1, attack.stageIndex))]
    : undefined;
  const activeAbilityId = beat?.abilityId ?? pattern?.abilityId;
  const presentation = enemyPresentation(actor, defs.actors.tryGet(actor.defId), defs, {
    // A controller is authoritative for rolled boss pattern pools, including null.
    ...(controller ? { patternIds: controller.patternIds } : {}),
    activePatternId: attack?.patternId ?? actor.components.castControl?.patternId,
    activeAbilityId,
    activeStageIndex: attack?.stageIndex,
  });
  if (presentation) {
    viewActor.abilityCues = presentation.abilities;
    if (presentation.activeCue) viewActor.activeCueId = presentation.activeCue.id;
    else delete viewActor.activeCueId;
    viewActor.motion = presentation.motion;
  }

  if (!attack || !pattern || !beat) return;
  const duration = attack.stage === 'telegraph'
    ? beat.telegraphMs
    : attack.stage === 'active'
      ? attack.activeMsRolled ?? beat.activeMs
      : pattern.recoveryMs;
  const safeDuration = Math.max(1, duration);
  viewActor.patternCast = {
    patternId: pattern.id,
    ...(activeAbilityId ? { abilityId: activeAbilityId } : {}),
    animationId: pattern.id,
    stage: attack.stage,
    progress: clamp01(attack.stageElapsedMs / safeDuration),
    remainingMs: Math.max(0, safeDuration - attack.stageElapsedMs),
  };
}
