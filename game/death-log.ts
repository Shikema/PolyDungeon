// Serializable death attribution for the post-death menu.
// The combat pipeline remains the source of truth: this module only observes its
// results and snapshots the small amount of run/hero data needed by the UI.

import type { CombatEvent } from '../engine/core/events.js';
import type { CombatResult } from '../engine/core/results.js';
import type { DamageType, Element } from '../engine/core/types.js';
import type { HeroClassId } from '../engine/core/hero_abilities.js';
import { heroXpThreshold } from '../engine/core/hero_progression.js';
import { isAlive, type Actor } from '../engine/sim/actor.js';
import type { World } from '../engine/sim/world.js';
import type { MapSession } from './map-session.js';

export type DeathCause = 'damage' | 'dotTick' | 'counterattack' | 'execution' | 'environment' | 'unknown';

export interface DeathLogEntry {
  version: 1;
  heroClass?: HeroClassId;
  subclassId?: string;
  /** Hero level and total XP at the moment of death, not the next run's values. */
  level: number;
  xp: number;
  xpThreshold: number;
  roomId?: string;
  roomPresetId?: string;
  arenaId?: 'boss' | 'elite';
  position: { x: number; y: number };
  timeMs: number;
  cause: DeathCause;
  sourceId: string;
  sourceName: string;
  abilityId?: string;
  damageType?: DamageType;
  element?: Element;
  isExecution: boolean;
  /** Effective damage for ordinary hits; execution has no separate amount. */
  amount?: number;
}

/** The pipeline observation is plain data; no DOM or renderer types cross this boundary. */
export interface DeathCombatObservation {
  world: World;
  event: CombatEvent;
  result: CombatResult;
  target?: Actor;
  source?: Actor;
  wasAlive: boolean;
}

function eventSourceId(event: CombatEvent): string | undefined {
  return 'sourceId' in event && typeof event.sourceId === 'string' ? event.sourceId : undefined;
}

function eventAbilityId(event: CombatEvent): string | undefined {
  return 'abilityId' in event && typeof event.abilityId === 'string' ? event.abilityId : undefined;
}

function eventDamageType(event: CombatEvent): DamageType | undefined {
  return 'damageType' in event && typeof event.damageType === 'string'
    ? event.damageType as DamageType
    : undefined;
}

function eventElement(event: CombatEvent): Element | undefined {
  return 'element' in event && typeof event.element === 'string' ? event.element as Element : undefined;
}

function sourceLabel(session: MapSession, sourceId: string, source?: Actor): string {
  const actorDef = source ? session.defs.actors.tryGet(source.defId) : undefined;
  if (actorDef?.name) return actorDef.name;
  if (source?.defId) return source.defId;
  const zone = session.content.zones.find((candidate) => candidate.id === sourceId);
  return zone?.label ?? sourceId;
}

function causeFor(event: CombatEvent, result: CombatResult): DeathCause {
  if (result.kind === 'execute' && result.executed) return 'execution';
  if (event.kind === 'dotTick') return 'dotTick';
  if (event.kind === 'counterattack') return 'counterattack';
  if (event.kind === 'damage' || result.kind === 'damage') return 'damage';
  return 'unknown';
}

/** Build a snapshot without retaining live actor or session references. */
export function createDeathLogEntry(
  session: MapSession,
  observation?: DeathCombatObservation,
): DeathLogEntry {
  const player = session.player;
  const progression = player.components.heroProgression;
  const hero = player.components.heroAbilities;
  const level = progression?.level ?? 1;
  const event = observation?.event;
  const result = observation?.result;
  const attribution = result?.kind === 'damage' || result?.kind === 'execute'
    ? result.attribution
    : undefined;
  const sourceId = attribution?.sourceId ?? (event ? eventSourceId(event) : undefined) ?? 'unknown';
  const source = observation?.source;
  const abilityId = attribution?.abilityId ?? (event ? eventAbilityId(event) : undefined);
  const damageType = attribution?.damageType ?? (event ? eventDamageType(event) : undefined);
  const element = attribution?.element ?? (event ? eventElement(event) : undefined);
  const isExecution = result?.kind === 'execute'
    ? result.executed
    : attribution?.isExecution === true;
  const entry: DeathLogEntry = {
    version: 1,
    ...(hero?.heroClass ?? progression?.heroClass
      ? { heroClass: (hero?.heroClass ?? progression?.heroClass) as HeroClassId }
      : {}),
    ...(hero?.subclassId ?? progression?.subclassId
      ? { subclassId: hero?.subclassId ?? progression?.subclassId }
      : {}),
    level,
    xp: progression?.xp ?? 0,
    xpThreshold: heroXpThreshold(level),
    ...(session.run ? {
      roomId: session.run.currentRoomId,
      roomPresetId: session.run.currentPresetId,
    } : {}),
    ...(session.activeArenaId ? { arenaId: session.activeArenaId } : {}),
    position: { x: player.pos.x, y: player.pos.y },
    timeMs: observation?.world.timeMs ?? session.world.timeMs,
    cause: event && result ? causeFor(event, result) : 'unknown',
    sourceId,
    sourceName: sourceLabel(session, sourceId, source),
    ...(abilityId !== undefined ? { abilityId } : {}),
    ...(damageType !== undefined ? { damageType } : {}),
    ...(element !== undefined ? { element } : {}),
    isExecution,
    ...(result?.kind === 'damage' ? { amount: result.dealt } : {}),
  };
  return entry;
}

function markPlayerDead(session: MapSession): void {
  session.flags.playerDead = true;
  session.main.flags.playerDead = true;
  const arena = session.activeArenaId ? session.arenas.get(session.activeArenaId) : undefined;
  if (arena) arena.flags.playerDead = true;
}

/** Observe the exact lethal result, including execution and DoT attribution. */
export function recordMapSessionDeath(session: MapSession, observation: DeathCombatObservation): void {
  const target = observation.target;
  if (!session.run || target?.id !== session.player.id || !observation.wasAlive || isAlive(target)) return;
  session.run.deathLog = createDeathLogEntry(session, observation);
  markPlayerDead(session);
}

/**
 * Fallback for a death caused by a direct map mutation rather than a combat result.
 * Normal gameplay always takes the observation path above.
 */
export function ensureMapSessionDeathLog(session: MapSession) {
  if (!session.run) return undefined;
  if (!isAlive(session.player)) {
    if (!session.run.deathLog) session.run.deathLog = createDeathLogEntry(session);
    markPlayerDead(session);
  }
  return session.run.deathLog;
}
