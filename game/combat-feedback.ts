// Bounded, presentation-only combat feedback observed after the canonical pipeline.
// The buffer lives outside World and save data; it never feeds back into simulation.

import type { CombatEvent } from '../engine/core/events.js';
import type { CombatResult } from '../engine/core/results.js';
import type { DamageType, Element } from '../engine/core/types.js';
import type { AbilityDef } from '../engine/core/definitions.js';
import type { Actor } from '../engine/sim/actor.js';
import type { World } from '../engine/sim/world.js';
import type { MapSession } from './map-session.js';

export interface CombatFeedbackObservation {
  world: World;
  event: CombatEvent;
  result: CombatResult;
  target?: Actor;
  source?: Actor;
}

export type CombatFeedbackKind = 'melee' | 'projectile' | 'area' | 'support' | 'summon' | 'control' | 'basic';

export interface CombatFeedbackView {
  id: string;
  eventKind: 'damage' | 'dotTick' | 'counterattack' | 'execute' | 'activation';
  sourceId: string;
  targetId: string;
  abilityId?: string;
  abilityKind?: CombatFeedbackKind;
  patternId?: string;
  statusId?: string;
  amount?: number;
  /** True only for an applied lethal result; drives a distinct death attribution burst. */
  lethal: boolean;
  damageType?: DamageType;
  element?: Element;
  x: number;
  y: number;
  z?: number;
  sourceX?: number;
  sourceY?: number;
  sourceZ?: number;
  color: number;
  startedAtMs: number;
  durationMs: number;
  progress: number;
  remainingMs: number;
}

interface StoredCombatFeedback extends Omit<CombatFeedbackView, 'progress' | 'remainingMs'> {}

const FEEDBACK_DURATION_MS = 650;
const FEEDBACK_LIMIT = 16;
const feedbackBySession = new WeakMap<MapSession, StoredCombatFeedback[]>();
let sequence = 0;

function eventSourceId(event: CombatEvent): string | undefined {
  return 'sourceId' in event && typeof event.sourceId === 'string' ? event.sourceId : undefined;
}

function eventTargetId(event: CombatEvent): string | undefined {
  return 'targetId' in event && typeof event.targetId === 'string' ? event.targetId : undefined;
}

function eventAbilityId(event: CombatEvent): string | undefined {
  return 'abilityId' in event && typeof event.abilityId === 'string' ? event.abilityId : undefined;
}

function eventPatternId(event: CombatEvent): string | undefined {
  return 'patternId' in event && typeof event.patternId === 'string' ? event.patternId : undefined;
}

function eventStatusId(event: CombatEvent): string | undefined {
  return 'statusId' in event && typeof event.statusId === 'string' ? event.statusId : undefined;
}

function eventDamageType(event: CombatEvent): DamageType | undefined {
  return 'damageType' in event && typeof event.damageType === 'string' ? event.damageType as DamageType : undefined;
}

function eventElement(event: CombatEvent): Element | undefined {
  return 'element' in event && typeof event.element === 'string' ? event.element as Element : undefined;
}

function resultSourceId(result: CombatResult): string | undefined {
  if (result.kind === 'damage') return result.attribution.sourceId;
  if (result.kind === 'execute') return result.sourceId;
  return undefined;
}

function resultAbilityId(result: CombatResult): string | undefined {
  if (result.kind === 'damage') return result.attribution.abilityId;
  if (result.kind === 'execute') return result.attribution.abilityId;
  return undefined;
}

function abilityKind(session: MapSession, abilityId: string | undefined): CombatFeedbackKind | undefined {
  if (!abilityId) return undefined;
  const ability: AbilityDef | undefined = session.defs.abilities.tryGet(abilityId)
    ?? session.defs.heroCombatAbilities.tryGet(abilityId);
  if (!ability) return undefined;
  if (ability.summon?.length) return 'summon';
  if (ability.healAmount || ability.cleanseStatusIds?.length || ability.selfStatusIds?.length) return 'support';
  if (ability.pull || ability.appliesStatusIds?.some((id) => ['rooted', 'frozen', 'taunted', 'webbed', 'stunned'].includes(id))) return 'control';
  if (ability.attackType === 'projectile') return 'projectile';
  if ((ability.areaRadius ?? 0) > 0 || ability.targeting === 'point' || ability.areaOrigin === 'caster') return 'area';
  if (ability.attackType === 'melee') return 'melee';
  return 'basic';
}

function feedbackColor(session: MapSession, source: Actor | undefined, sourceId: string, damageType: DamageType | undefined): number {
  if (source?.team === 'player' || sourceId === session.player.id) return 0x93c5fd;
  if (damageType === 'holy' || damageType === 'pure') return 0xfde047;
  if (damageType === 'cursed') return 0xa855f7;
  return 0xef4444;
}

/** Record only an applied combat result; rejected/preview events never enter the buffer. */
export function recordCombatFeedback(session: MapSession, observation: CombatFeedbackObservation): void {
  const { event, result, target, source, world } = observation;
  const eventKind = event.kind;
  if (eventKind !== 'damage' && eventKind !== 'dotTick' && eventKind !== 'counterattack' && eventKind !== 'execute') return;
  if (eventKind === 'execute' && (result.kind !== 'execute' || !result.executed)) return;
  if (eventKind !== 'execute' && result.kind !== 'damage') return;
  const targetId = eventTargetId(event) ?? (result.kind === 'damage' || result.kind === 'execute' ? result.targetId : undefined);
  if (!targetId) return;
  const sourceId = resultSourceId(result) ?? eventSourceId(event) ?? 'unknown';
  const abilityId = resultAbilityId(result) ?? eventAbilityId(event);
  const kind = abilityKind(session, abilityId);
  const damageType = result.kind === 'damage' || result.kind === 'execute'
    ? result.attribution.damageType
    : eventDamageType(event);
  const element = result.kind === 'damage' || result.kind === 'execute'
    ? result.attribution.element
    : eventElement(event);
  const targetActor = target ?? world.actors.get(targetId);
  const targetPos = targetActor?.pos ?? (targetId === session.player.id ? session.player.pos : undefined);
  if (!targetPos) return;
  const attributedSource = source?.id === sourceId ? source : world.actors.get(sourceId);
  const sourcePos = attributedSource?.pos;
  const amount = result.kind === 'damage' ? result.dealt : undefined;
  const entry: StoredCombatFeedback = {
    id: `combat_${sequence += 1}`,
    eventKind,
    sourceId,
    targetId,
    ...(abilityId ? { abilityId } : {}),
    ...(kind ? { abilityKind: kind } : {}),
    ...(eventPatternId(event) ? { patternId: eventPatternId(event) } : {}),
    ...(eventStatusId(event) ? { statusId: eventStatusId(event) } : {}),
    ...(amount !== undefined ? { amount } : {}),
    lethal: result.kind === 'damage' ? result.lethal : result.kind === 'execute' ? result.executed : false,
    ...(damageType ? { damageType } : {}),
    ...(element ? { element } : {}),
    x: targetPos.x,
    y: targetPos.y,
    ...('z' in targetPos && typeof targetPos.z === 'number' ? { z: targetPos.z } : {}),
    ...(sourcePos ? {
      sourceX: sourcePos.x,
      sourceY: sourcePos.y,
      ...('z' in sourcePos && typeof sourcePos.z === 'number' ? { sourceZ: sourcePos.z } : {}),
    } : {}),
    color: feedbackColor(session, source, sourceId, damageType),
    startedAtMs: world.timeMs,
    durationMs: FEEDBACK_DURATION_MS,
  };
  const buffer = feedbackBySession.get(session) ?? [];
  buffer.push(entry);
  if (buffer.length > FEEDBACK_LIMIT) buffer.splice(0, buffer.length - FEEDBACK_LIMIT);
  feedbackBySession.set(session, buffer);
}

/** Return a fresh, bounded snapshot for the current render; expired entries stay invisible. */
export function combatFeedbackViews(session: MapSession, nowMs = session.world.timeMs): CombatFeedbackView[] {
  return (feedbackBySession.get(session) ?? [])
    .filter((entry) => nowMs >= entry.startedAtMs && nowMs - entry.startedAtMs < entry.durationMs)
    .map((entry) => {
      const elapsed = Math.max(0, nowMs - entry.startedAtMs);
      return {
        ...entry,
        progress: elapsed / entry.durationMs,
        remainingMs: Math.max(0, entry.durationMs - elapsed),
      };
    });
}

/** Clear transient feedback on an explicit session reset; never called by combat itself. */
export function clearCombatFeedback(session: MapSession): void {
  feedbackBySession.delete(session);
}
