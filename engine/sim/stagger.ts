// Q8 punish-window stagger. This is an observer around the existing combat event
// pipeline, not a second attack controller or a change to pattern selection.

import type { CombatEvent } from '../core/events.js';
import { statusApplyEvent } from '../core/events.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { DamageResult } from '../core/results.js';
import type { World } from './world.js';
import { isAlive } from './actor.js';
import {
  activeAttacks,
  isBossStaggered,
  type BossAttackState,
  type BossController,
} from './boss.js';

export const Q8_PUNISH_HITS = 3;
export const Q8_STAGGER_RECOVERY_CUT = 0.75;
export const Q8_STAGGER_STATUS_ID = 'staggered';
/** Elites are staggered for half of the content duration; bosses are immune. */
export const Q8_ELITE_STAGGER_DURATION_SCALE = 0.5;

/**
 * Q8 scope by actor kind: ordinary mobs get the full stun, elites get half of it,
 * and bosses (plus every non-combat kind) are immune to the punish stagger.
 * `null` means the actor must never receive the stagger from this rule.
 */
export function staggerDurationScale(kind: string): number | null {
  if (kind === 'enemy') return 1;
  if (kind === 'elite') return Q8_ELITE_STAGGER_DURATION_SCALE;
  return null;
}

export type BossControllerProvider = (world: World) => Iterable<BossController>;

function recoveryWindow(controller: BossController): BossAttackState | undefined {
  return activeAttacks(controller).find((attack) => attack.stage === 'recovery');
}

function windowKey(world: World, attack: BossAttackState): string {
  // stageElapsed and world.time advance together, so their difference identifies
  // this recovery without storing a non-serializable object reference.
  const startedAt = Math.round((world.timeMs - attack.stageElapsedMs) * 1000) / 1000;
  return `${attack.patternId}:${attack.stageIndex}:${startedAt}`;
}

/**
 * Count one effective, direct player hit against a mob/elite in recovery.
 * Blocked hits, DoT ticks, hits outside recovery, and hits during an existing
 * stagger do not advance the counter. The third hit applies the content status
 * through the normal pipeline and arms the existing recovery-cut primitive.
 * Bosses are immune: they neither accumulate punish hits nor receive the status.
 */
export function recordBossPunishHit(
  world: World,
  controller: BossController,
  pipeline: CombatPipeline,
  result: DamageResult,
): boolean {
  const boss = world.actors.get(controller.bossId);
  if (!boss || !isAlive(boss)) return false;
  const durationScale = staggerDurationScale(boss.kind);
  if (durationScale === null) return false;
  if (result.targetId !== controller.bossId || result.dealt <= 0) return false;
  if (isBossStaggered(world, controller) || controller.punishStaggered) return false;
  const recovery = recoveryWindow(controller);
  if (!recovery) return false;

  const key = windowKey(world, recovery);
  if (controller.punishWindowKey !== key) {
    controller.punishWindowKey = key;
    controller.punishHitCount = 0;
    controller.punishStaggered = false;
  }
  controller.punishHitCount += 1;
  if (controller.punishHitCount < Q8_PUNISH_HITS) return false;

  const def = controller.defs.statuses.tryGet(Q8_STAGGER_STATUS_ID);
  if (!def) return false;
  const applied = pipeline.resolveEvent(
    world,
    statusApplyEvent({
      sourceId: 'player',
      targetId: controller.bossId,
      statusId: Q8_STAGGER_STATUS_ID,
      abilityId: 'q8_punish',
      // Mobs use the authored duration; elites get exactly half of it.
      duration: Math.round(def.durationMs * durationScale),
    }),
  );
  if (applied.kind !== 'statusApply' || !applied.applied) return false;
  controller.punishHitCount = 0;
  controller.punishStaggered = true;
  controller.recoveryCut = Q8_STAGGER_RECOVERY_CUT;
  return true;
}

/**
 * Instrument an existing pipeline once. The provider is resolved at event time so
 * map sessions can switch between their main-map controllers and a retained arena.
 */
export function instrumentBossStagger(
  pipe: CombatPipeline,
  provider: BossControllerProvider,
): CombatPipeline {
  if (instrumentedBossPipelines.has(pipe)) return pipe;
  const resolve = pipe.resolveEvent;
  pipe.resolveEvent = (world, event: CombatEvent) => {
    const result = resolve(world, event);
    if (
      event.kind === 'damage'
      && event.sourceId === 'player'
      && result.kind === 'damage'
      && result.dealt > 0
    ) {
      for (const controller of provider(world)) {
        if (result.targetId === controller.bossId) {
          recordBossPunishHit(world, controller, pipe, result);
        }
      }
    }
    return result;
  };
  instrumentedBossPipelines.set(pipe, provider);
  return pipe;
}

const instrumentedBossPipelines = new WeakMap<CombatPipeline, BossControllerProvider>();
