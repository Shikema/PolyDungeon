// Data-driven status combos used by enemy abilities.
//
// A reaction is considered only after a real status was applied. It may consume the
// two statuses and emit another bounded damage/status sequence through the normal
// combat pipeline. Reactions do not recursively trigger themselves; a chain is
// deliberately bounded to one reaction per incoming status application.

import type { DefinitionSet, StatusReactionDef } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { CombatResult } from '../core/results.js';
import { damageEvent, statusApplyEvent, statusRemoveEvent } from '../core/events.js';
import type { Actor, StatusInstance } from './actor.js';
import { isAlive } from './actor.js';
import type { World } from './world.js';

interface ReactionCandidate {
  other: StatusInstance;
  reaction: StatusReactionDef;
}

function subclassOf(actor: Actor | undefined, defs: DefinitionSet): string | undefined {
  if (!actor) return undefined;
  return defs.actors.tryGet(actor.defId)?.enemyKit?.subclassId;
}

function activeStatus(target: Actor, statusId: string): StatusInstance | undefined {
  return target.components.statuses?.find((status) => status.statusId === statusId && status.remainingMs > 0);
}

/**
 * Resolve at most one authored reaction for a newly applied status.
 * `sameSubclassOnly` compares the immutable enemyKit of the two source actors;
 * `differentSourceOnly` prevents one mob's own multi-status cast from being
 * mistaken for cooperation between two mobs.
 */
export function resolveStatusReactions(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  targetId: string,
  statusId: string,
  sourceId: string,
  abilityId?: string,
): CombatResult[] {
  const target = world.actors.get(targetId);
  const source = world.actors.get(sourceId);
  if (!target || !source || !isAlive(target) || !isAlive(source)) return [];
  const trigger = activeStatus(target, statusId);
  const triggerDef = defs.statuses.tryGet(statusId);
  if (!trigger || !triggerDef) return [];
  // The combo's participants are the sources of the two statuses, not merely the
  // actor whose latest cast refreshed one of them.
  const comboSource = world.actors.get(trigger.sourceId) ?? source;

  const candidates: ReactionCandidate[] = [];
  for (const other of target.components.statuses ?? []) {
    if (other === trigger || other.remainingMs <= 0 || other.statusId === statusId) continue;
    const otherDef = defs.statuses.tryGet(other.statusId);
    for (const reaction of triggerDef.reactions ?? []) {
      if (reaction.withStatusId === other.statusId) candidates.push({ other, reaction });
    }
    for (const reaction of otherDef?.reactions ?? []) {
      if (reaction.withStatusId === trigger.statusId) candidates.push({ other, reaction });
    }
  }
  candidates.sort((a, b) => a.other.statusId.localeCompare(b.other.statusId)
    || a.reaction.withStatusId.localeCompare(b.reaction.withStatusId));

  for (const { other, reaction } of candidates) {
    if (reaction.differentSourceOnly === true && other.sourceId === trigger.sourceId) continue;
    if (reaction.sameSubclassOnly === true) {
      const sourceKit = subclassOf(comboSource, defs);
      const otherKit = subclassOf(world.actors.get(other.sourceId), defs);
      if (!sourceKit || !otherKit || sourceKit !== otherKit) continue;
    }
    const removals = reaction.removeStatusIds ?? [];
    if (removals.some((id) => !activeStatus(target, id))) continue;

    const results: CombatResult[] = [];
    if (reaction.damage && reaction.damage.amount > 0) {
      results.push(pipeline.resolveEvent(world, damageEvent({
        sourceId,
        targetId,
        damageType: reaction.damage.damageType,
        ...(reaction.damage.element !== undefined ? { element: reaction.damage.element } : {}),
        amount: reaction.damage.amount,
        ...(abilityId !== undefined ? { abilityId } : {}),
      })));
      if (!isAlive(target)) return results;
    }
    for (const id of removals) {
      results.push(pipeline.resolveEvent(world, statusRemoveEvent({ sourceId, targetId, statusId: id })));
    }
    for (const id of reaction.applyStatusIds ?? []) {
      results.push(pipeline.resolveEvent(world, statusApplyEvent({
        sourceId,
        targetId,
        statusId: id,
        ...(abilityId !== undefined ? { abilityId } : {}),
      })));
    }
    return results;
  }
  return [];
}
