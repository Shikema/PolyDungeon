// DOM-free player HUD and minimap view models.
// All values are read from canonical actor/session state; this module never mutates
// gameplay state and never creates renderer or DOM objects.

import type { Actor } from '../engine/sim/actor.js';
import type { World } from '../engine/sim/world.js';
import type { DefinitionSet } from '../engine/core/definitions.js';
import type { MapRect } from '../engine/core/map.js';
import { isEnemyCombatKind } from '../engine/core/types.js';
import { heroAbilityBindingForActor } from '../engine/core/hero_abilities.js';
import { abilityCooldownReadyAt, abilityCooldownRemaining } from '../engine/sim/abilities.js';
import { DODGE_COOLDOWN_MS, dodgeCooldownRemaining } from '../engine/sim/dodge.js';
import { resolveHeroAbilityDef } from '../engine/sim/hero-elements.js';
import { skillsetView } from '../engine/sim/skillset.js';
import { ownedSkillTrigger } from '../engine/core/skillset.js';
import { HERO_BASIC_ABILITY_IDS_BY_CLASS } from './content/hero-basic-abilities.js';
import { heroProgressionView } from './hero-session.js';
import { pendingRunRoomReward, type RunState } from './run-state.js';

export interface PlayerHudSource {
  player: Actor;
  world: World;
  defs: DefinitionSet;
  targets: Actor[];
}

export interface PlayerStatusView {
  id: string;
  label: string;
  kind: string;
  stacks: number;
  remainingMs: number;
}

export interface PlayerPassiveView {
  id: string;
  label: string;
  level: number;
}

export interface PlayerCooldownView {
  id: string;
  label: string;
  kind: 'ability' | 'dodge';
  /** Absolute canonical ready-at timestamp, where one exists. */
  readyAtMs: number;
  /** Duration used only to draw the radial fraction. */
  durationMs: number;
  remainingMs: number;
  /** 0 at the start of cooldown, 1 when ready. */
  progress: number;
}

export interface PlayerPanelView {
  hp: number;
  maxHp: number;
  hpRatio: number;
  className: string;
  subclassName?: string;
  baseKitName?: string;
  level: number;
  maxLevel: number;
  xp: string;
  stats: { attack: number; defense: number; speed: number };
  statuses: PlayerStatusView[];
  /** Live/owned passives only; metadata-only design bindings are omitted. */
  passives: PlayerPassiveView[];
  /** Optional canonical DPS. Absent until a damage-history adapter exists. */
  dps?: number;
  cooldowns: PlayerCooldownView[];
}

export interface MinimapEnemyView {
  id: string;
  x: number;
  y: number;
  kind: 'enemy' | 'boss' | 'elite' | 'minion';
}

export interface MinimapDoorView {
  id: string;
  label: string;
  x: number;
  y: number;
  locked: boolean;
}

export interface MinimapView {
  bounds: MapRect;
  player: { x: number; y: number; facing: { x: number; y: number } };
  enemies: MinimapEnemyView[];
  doors: MinimapDoorView[];
  target?: { id: string; x: number; y: number };
  objective: string;
}

export interface PlayerHudOptions {
  bounds: MapRect;
  scene: 'map' | 'room' | 'arena';
  run?: RunState;
  /** Optional scene-specific objective; otherwise derived from canonical state. */
  objective?: string;
}

export interface PlayerHudModel {
  panel: PlayerPanelView;
  minimap: MinimapView;
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function statusLabel(id: string): string {
  return id.replace(/_/g, ' ').toUpperCase();
}

function abilityLabel(source: PlayerHudSource, abilityId: string, fallback: string): string {
  return heroAbilityBindingForActor(source.defs, source.player, abilityId)?.name ?? fallback;
}

interface CooldownCandidate {
  id: string;
  label: string;
  triggerReadyAtMs?: number;
  triggerDurationMs?: number;
}

function cooldownCandidates(source: PlayerHudSource): CooldownCandidate[] {
  const { player, defs } = source;
  const progression = heroProgressionView(source);
  const heroClass = player.components.heroAbilities?.heroClass;
  const candidates = new Map<string, CooldownCandidate>();
  const add = (candidate: CooldownCandidate): void => {
    const previous = candidates.get(candidate.id);
    candidates.set(candidate.id, previous ? {
      ...candidate,
      label: previous.label === candidate.id ? candidate.label : previous.label,
      triggerReadyAtMs: Math.max(previous.triggerReadyAtMs ?? 0, candidate.triggerReadyAtMs ?? 0) || undefined,
      triggerDurationMs: Math.max(previous.triggerDurationMs ?? 0, candidate.triggerDurationMs ?? 0) || undefined,
    } : candidate);
  };

  const basicId = heroClass ? HERO_BASIC_ABILITY_IDS_BY_CLASS[heroClass] : undefined;
  if (basicId) add({ id: basicId, label: abilityLabel(source, basicId, basicId) });
  for (const ability of progression?.abilities ?? []) {
    // Passive rules are shown through the kit/class text, not as fake cooldown buttons.
    if (ability.slot === 'passive') continue;
    add({
      id: ability.id,
      label: abilityLabel(source, ability.id, ability.id),
      triggerReadyAtMs: player.components.heroAbilities?.triggerCooldowns?.[ability.id],
      triggerDurationMs: heroAbilityBindingForActor(defs, player, ability.id)?.trigger?.cooldownMs,
    });
  }
  for (const skill of skillsetView(player)) {
    const skillDef = defs.skills.tryGet(skill.id);
    const abilityId = skillDef?.abilityId;
    if (!abilityId) continue;
    add({
      id: abilityId,
      label: `${skill.id}·${skill.level}`,
      triggerReadyAtMs: player.components.skillset?.triggerCooldowns?.[skill.id],
      triggerDurationMs: ownedSkillTrigger(defs, player, skill.id)?.level.trigger?.cooldownMs,
    });
  }
  // Legacy field actors do not necessarily have a broad-class component.
  if (!heroClass) {
    for (const id of ['slash', 'arc_bolt']) {
      if (defs.abilities.has(id)) add({ id, label: id });
    }
  }
  return [...candidates.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function cooldownViews(source: PlayerHudSource, nowMs: number): PlayerCooldownView[] {
  const { player, defs } = source;
  const views: PlayerCooldownView[] = [];
  for (const candidate of cooldownCandidates(source)) {
    // A design binding is not a live combat ability. In particular, never fall
    // back to a same-id enemy definition just to display a cooldown button.
    if (heroAbilityBindingForActor(defs, player, candidate.id)?.combat === false) continue;
    const definition = resolveHeroAbilityDef(defs, player, candidate.id);
    if (!definition) continue;
    const abilityReadyAtMs = abilityCooldownReadyAt(player, candidate.id) ?? 0;
    const abilityRemainingMs = abilityCooldownRemaining(player, candidate.id, nowMs);
    const triggerRemainingMs = Math.max(0, (candidate.triggerReadyAtMs ?? 0) - nowMs);
    const remainingMs = Math.max(abilityRemainingMs, triggerRemainingMs);
    const triggerOwnsCooldown = triggerRemainingMs > abilityRemainingMs;
    const durationMs = triggerOwnsCooldown
      ? candidate.triggerDurationMs ?? 0
      : definition.cooldownMs ?? 0;
    views.push({
      id: candidate.id,
      label: candidate.label,
      kind: 'ability',
      readyAtMs: Math.max(abilityReadyAtMs, candidate.triggerReadyAtMs ?? 0),
      durationMs,
      remainingMs,
      progress: remainingMs <= 0 ? 1 : durationMs > 0 ? clamp01(1 - remainingMs / durationMs) : 0,
    });
  }
  const dodgeRemainingMs = dodgeCooldownRemaining(player, nowMs);
  views.push({
    id: 'dodge',
    label: 'DODGE',
    kind: 'dodge',
    readyAtMs: player.components.dodge?.cooldownUntilMs ?? 0,
    durationMs: DODGE_COOLDOWN_MS,
    remainingMs: dodgeRemainingMs,
    progress: clamp01(1 - dodgeRemainingMs / DODGE_COOLDOWN_MS),
  });
  return views.sort((a, b) => a.id.localeCompare(b.id));
}

function passiveViews(source: PlayerHudSource): PlayerPassiveView[] {
  const { player, defs } = source;
  const views = new Map<string, PlayerPassiveView>();
  for (const ability of heroProgressionView(source)?.abilities ?? []) {
    if (ability.slot !== 'passive' || ability.effectiveLevel <= 0) continue;
    const binding = heroAbilityBindingForActor(defs, player, ability.id);
    // As with cooldowns, never present an unimplemented design binding as live.
    if (!binding || binding.combat === false) continue;
    views.set(ability.id, {
      id: ability.id,
      label: abilityLabel(source, ability.id, ability.id),
      level: ability.effectiveLevel,
    });
  }
  // Owned skill passives carry their folded current-level modifiers in the
  // canonical skillset state. Automatic skills without passives stay out.
  for (const [id, state] of Object.entries(player.components.skillset?.skills ?? {})) {
    if (state.passive === undefined || views.has(id)) continue;
    views.set(id, { id, label: id, level: state.level });
  }
  return [...views.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function playerPanel(source: PlayerHudSource, nowMs: number): PlayerPanelView {
  const { player, defs } = source;
  const progression = heroProgressionView(source);
  const hero = player.components.heroAbilities;
  const maxHp = Number.isFinite(player.maxHp) ? Math.max(0, player.maxHp) : 0;
  const hp = Number.isFinite(player.hp) ? Math.max(0, player.hp) : 0;
  const statuses = (player.components.statuses ?? [])
    .filter((status) => status.remainingMs > 0)
    .map((status) => ({
      id: status.statusId,
      label: statusLabel(status.statusId),
      kind: defs.statuses.tryGet(status.statusId)?.kind ?? 'unknown',
      stacks: status.stacks,
      remainingMs: Math.max(0, status.remainingMs),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const xp = progression
    ? progression.level >= progression.maxLevel
      ? 'MAX'
      : `${Math.max(0, progression.xp - progression.xpThreshold)} / ${progression.xpToNext}`
    : '—';
  return {
    hp,
    maxHp,
    hpRatio: maxHp > 0 ? clamp01(hp / maxHp) : 0,
    className: progression?.className ?? hero?.heroClass ?? '—',
    ...(progression?.subclassName ? { subclassName: progression.subclassName } : {}),
    ...(progression?.baseKitName ? { baseKitName: progression.baseKitName } : {}),
    // Zero is an explicit "no progression component" sentinel, not a fabricated
    // level; the DOM adapter renders that case as an em dash.
    level: progression?.level ?? 0,
    maxLevel: progression?.maxLevel ?? 0,
    xp,
    stats: progression?.stats ?? {
      attack: player.stats.attack,
      defense: player.stats.defense,
      speed: player.speed,
    },
    statuses,
    passives: passiveViews(source),
    cooldowns: cooldownViews(source, nowMs),
  };
}

function minimapEnemies(source: PlayerHudSource): MinimapEnemyView[] {
  const { player, world } = source;
  return [...world.actors.values()]
    .filter((actor) => actor.id !== player.id && actor.alive
      && isEnemyCombatKind(actor.kind) && actor.team !== 'neutral' && actor.team !== player.team)
    .map((actor): MinimapEnemyView => ({
      id: actor.id,
      x: actor.pos.x,
      y: actor.pos.y,
      kind: actor.kind === 'boss' ? 'boss' : actor.kind === 'elite' ? 'elite' : actor.kind === 'minion' ? 'minion' : 'enemy',
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function minimapDoors(options: PlayerHudOptions, enemiesRemain: boolean): MinimapDoorView[] {
  const run = options.run;
  if (!run) return [];
  const locked = run.lockedDoors[run.currentRoomId] ?? [];
  const rewardPending = pendingRunRoomReward(run) !== undefined;
  return run.doors.map((door) => ({
    id: door.id,
    label: door.label,
    x: (door.rect.minX + door.rect.maxX) / 2,
    y: (door.rect.minY + door.rect.maxY) / 2,
    locked: locked.includes(door.id) || enemiesRemain || rewardPending,
  }));
}

function livingEnemiesRemain(source: PlayerHudSource): boolean {
  return [...source.world.actors.values()].some((actor) => actor.team === 'enemy' && actor.alive);
}

function objective(options: PlayerHudOptions, enemiesRemain: boolean): string {
  if (options.objective) return options.objective;
  if (options.scene === 'arena') return enemiesRemain ? 'Defeat the arena enemies' : 'Arena clear';
  if (options.scene === 'room') {
    if (pendingRunRoomReward(options.run)) return 'Choose a room reward';
    return enemiesRemain ? 'Clear the room' : 'Choose a door';
  }
  return enemiesRemain ? 'Clear enemies' : 'Explore the map';
}

function minimap(source: PlayerHudSource, options: PlayerHudOptions): MinimapView {
  const enemies = minimapEnemies(source);
  // Prefer the canonical in-flight cast target; nearest enemy is only the
  // deterministic fallback when there is no active cast target.
  const castTargetId = source.player.components.abilities?.cast?.targetId;
  const castTarget = enemies.find((enemy) => enemy.id === castTargetId);
  const target = castTarget ?? enemies.reduce<(MinimapEnemyView & { distance: number }) | undefined>((best, enemy) => {
    const distance = Math.hypot(enemy.x - source.player.pos.x, enemy.y - source.player.pos.y);
    if (!best || distance < best.distance - 1e-9
      || (Math.abs(distance - best.distance) <= 1e-9 && enemy.id < best.id)) {
      return { ...enemy, distance };
    }
    return best;
  }, undefined);
  const enemiesRemain = livingEnemiesRemain(source);
  return {
    bounds: { ...options.bounds },
    player: {
      x: source.player.pos.x,
      y: source.player.pos.y,
      facing: { x: source.player.facing.x, y: source.player.facing.y },
    },
    enemies: enemies.map(({ id, x, y, kind }) => ({ id, x, y, kind })),
    doors: minimapDoors(options, enemiesRemain),
    ...(target ? { target: { id: target.id, x: target.x, y: target.y } } : {}),
    objective: objective(options, enemiesRemain),
  };
}

/** Build the complete canonical player HUD model for map, room or retained arena. */
export function playerHudModel(source: PlayerHudSource, options: PlayerHudOptions): PlayerHudModel {
  const nowMs = source.world.timeMs;
  return {
    panel: playerPanel(source, nowMs),
    minimap: minimap(source, options),
  };
}
