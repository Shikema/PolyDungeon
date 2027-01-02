// DOM-free player HUD and minimap view models.
// All values are read from canonical actor/session state; this module never mutates
// gameplay state and never creates renderer or DOM objects.

import type { Actor } from '../engine/sim/actor.js';
import type { World } from '../engine/sim/world.js';
import type { AbilityDef, DefinitionSet } from '../engine/core/definitions.js';
import type { MapRect } from '../engine/core/map.js';
import { isEnemyCombatKind } from '../engine/core/types.js';
import { heroAbilityAccess, heroAbilityBindingForActor, type HeroAbilityTrigger } from '../engine/core/hero_abilities.js';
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

export type PlayerAbilityIcon = 'melee' | 'projectile' | 'area' | 'support' | 'summon' | 'control' | 'basic';

export interface PlayerPassiveView {
  id: string;
  label: string;
  level: number;
  /** Auto-cast abilities share this panel but retain their own radial cooldown. */
  kind?: 'passive' | 'auto-cast';
  icon?: PlayerAbilityIcon;
  color?: number;
  description?: string;
  details?: string[];
  cooldown?: PlayerCooldownView;
}

export interface PlayerCooldownView {
  id: string;
  label: string;
  kind: 'ability' | 'dodge';
  /** Icon and description are presentation metadata; no gameplay rules live here. */
  icon?: PlayerAbilityIcon;
  color?: number;
  description?: string;
  details?: string[];
  level?: number;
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
  return heroAbilityBindingForActor(source.defs, source.player, abilityId)?.name ?? fallback.replace(/_/g, ' ');
}

interface CooldownCandidate {
  id: string;
  label: string;
  slot: 'basic' | 'short' | 'ultimate' | 'skill';
  level?: number;
  trigger?: HeroAbilityTrigger;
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
  if (basicId) add({ id: basicId, label: abilityLabel(source, basicId, basicId), slot: 'basic', level: 1 });
  for (const ability of progression?.abilities ?? []) {
    // Passive rules are shown through the kit/class text, not as fake cooldown buttons.
    if (ability.slot === 'passive') continue;
    add({
      id: ability.id,
      label: abilityLabel(source, ability.id, ability.id),
      slot: ability.slot,
      level: ability.effectiveLevel,
      trigger: heroAbilityBindingForActor(defs, player, ability.id)?.trigger,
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
      label: abilityLabel(source, abilityId, skill.id),
      slot: 'skill',
      level: skill.level,
      trigger: ownedSkillTrigger(defs, player, skill.id)?.level.trigger,
      triggerReadyAtMs: player.components.skillset?.triggerCooldowns?.[skill.id],
      triggerDurationMs: ownedSkillTrigger(defs, player, skill.id)?.level.trigger?.cooldownMs,
    });
  }
  // Legacy field actors do not necessarily have a broad-class component.
  if (!heroClass) {
    for (const id of ['slash', 'arc_bolt']) {
      if (defs.abilities.has(id)) add({ id, label: id, slot: 'basic', level: 1 });
    }
  }
  return [...candidates.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function cooldownViewForCandidate(
  source: PlayerHudSource,
  candidate: CooldownCandidate,
  nowMs: number,
): PlayerCooldownView | undefined {
  const { player, defs } = source;
  // A design binding is not a live combat ability. In particular, never fall
  // back to a same-id enemy definition just to display a cooldown button.
  const binding = heroAbilityBindingForActor(defs, player, candidate.id);
  if (binding?.combat === false) return undefined;
  // Passive skills have their own always-on access rules and are shown in the
  // passive panel. Active short/ultimate bindings must still be unlocked.
  if (binding && binding.slot !== 'passive') {
    const access = heroAbilityAccess(defs, player, candidate.id);
    if (access && !access.allowed) return undefined;
  }
  const definition = resolveHeroAbilityDef(defs, player, candidate.id);
  if (!definition) return undefined;
  const abilityReadyAtMs = abilityCooldownReadyAt(player, candidate.id) ?? 0;
  const abilityRemainingMs = abilityCooldownRemaining(player, candidate.id, nowMs);
  const triggerRemainingMs = Math.max(0, (candidate.triggerReadyAtMs ?? 0) - nowMs);
  const remainingMs = Math.max(abilityRemainingMs, triggerRemainingMs);
  const triggerOwnsCooldown = triggerRemainingMs > abilityRemainingMs;
  const durationMs = triggerOwnsCooldown
    ? candidate.triggerDurationMs ?? 0
    : definition.cooldownMs ?? 0;
  const presentation = passivePresentation(source, candidate.id, definition, candidate);
  return {
    id: candidate.id,
    label: candidate.label,
    kind: 'ability',
    ...presentation,
    ...(candidate.level !== undefined ? { level: candidate.level } : {}),
    readyAtMs: Math.max(abilityReadyAtMs, candidate.triggerReadyAtMs ?? 0),
    durationMs,
    remainingMs,
    progress: remainingMs <= 0 ? 1 : durationMs > 0 ? clamp01(1 - remainingMs / durationMs) : 0,
  };
}

function isAutomaticCandidate(candidate: CooldownCandidate, definition: AbilityDef | undefined): boolean {
  return candidate.slot !== 'basic' && Boolean(definition?.autoCast || candidate.trigger);
}

function cooldownViews(source: PlayerHudSource, nowMs: number): PlayerCooldownView[] {
  const { player, defs } = source;
  const views: PlayerCooldownView[] = [];
  for (const candidate of cooldownCandidates(source)) {
    const view = cooldownViewForCandidate(source, candidate, nowMs);
    if (!view) continue;
    // Triggered skills and non-basic automatic abilities live in the passive/icon
    // panel. Basic attack and dodge remain the explicit gameplay controls.
    if (isAutomaticCandidate(candidate, resolveHeroAbilityDef(defs, player, candidate.id))) continue;
    views.push(view);
  }
  const dodgeRemainingMs = dodgeCooldownRemaining(player, nowMs);
  views.push({
    id: 'dodge',
    label: 'DODGE',
    kind: 'dodge',
    icon: 'control',
    color: 0x38bdf8,
    description: 'Короткое уклонение с неуязвимостью на каноническое время dodge.',
    details: [`Перезарядка: ${formatDuration(DODGE_COOLDOWN_MS)}`],
    readyAtMs: player.components.dodge?.cooldownUntilMs ?? 0,
    durationMs: DODGE_COOLDOWN_MS,
    remainingMs: dodgeRemainingMs,
    progress: clamp01(1 - dodgeRemainingMs / DODGE_COOLDOWN_MS),
  });
  return views.sort((a, b) => a.id.localeCompare(b.id));
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, milliseconds) / 1000;
  return `${Number(seconds.toFixed(2))}s`;
}

function triggerLabel(trigger: HeroAbilityTrigger | undefined): string {
  if (!trigger) return 'автоматически';
  if (trigger.allOf) return trigger.allOf.map((part) => triggerLabel(part)).join(' + ');
  if (trigger.anyOf) return trigger.anyOf.map((part) => triggerLabel(part)).join(' или ');
  const labels: Record<string, string> = {
    always: 'при готовности', targetInRange: 'цель в досягаемости', hpBelow: 'HP ниже порога',
    hpAbove: 'HP выше порога', targetHpBelow: 'HP цели ниже порога', statusActive: 'статус активен',
    heroStatusActive: 'на герое статус', heroDebuffActive: 'на герое дебафф',
    statusCountAtLeast: 'достаточно статусов', enemyCountAtLeast: 'достаточно врагов',
    enemyCasting: 'враг кастует', heroTargeted: 'герой атакован', summonCount: 'количество призывов',
    deadNearby: 'рядом труп', moving: 'в движении', notMoving: 'неподвижен',
    dodgeActive: 'dodge активен', aligned: 'цели на одной линии',
  };
  let label = labels[trigger.when ?? 'always'] ?? trigger.when ?? 'автоматически';
  if (trigger.threshold !== undefined) label += ` · ${Math.round(trigger.threshold * 100)}%`;
  if (trigger.statusId) label += ` · ${trigger.statusId}`;
  if (trigger.count !== undefined) label += ` · ×${trigger.count}`;
  if (trigger.radius !== undefined) label += ` · радиус ${trigger.radius}`;
  if (trigger.cooldownMs !== undefined) label += ` · ${formatDuration(trigger.cooldownMs)}`;
  return label;
}

function abilityIcon(ability: AbilityDef | undefined): PlayerAbilityIcon {
  if (!ability) return 'basic';
  if (ability.healAmount || ability.cleanseStatusIds?.length || ability.selfStatusIds?.length) return 'support';
  if (ability.summon?.length) return 'summon';
  if (ability.pull || ability.appliesStatusIds?.some((id) => ['rooted', 'frozen', 'taunted', 'webbed', 'stunned'].includes(id))) return 'control';
  if (ability.attackType === 'projectile') return 'projectile';
  if ((ability.areaRadius ?? 0) > 0 || ability.targeting === 'point' || ability.areaOrigin === 'caster') return 'area';
  if (ability.attackType === 'melee') return 'melee';
  return 'basic';
}

function abilityColor(ability: AbilityDef | undefined, icon: PlayerAbilityIcon): number {
  if (icon === 'support') return 0x4ade80;
  if (icon === 'summon') return 0xc084fc;
  if (icon === 'control') return 0x38bdf8;
  if (ability?.element === 'ice') return 0x67e8f9;
  if (ability?.element === 'fire') return 0xf97316;
  if (ability?.element === 'lightning') return 0xfde047;
  if (ability?.element === 'void' || ability?.damageType === 'cursed') return 0xa855f7;
  if (ability?.damageType === 'physical') return 0xef4444;
  if (ability?.damageType === 'magical') return 0x38bdf8;
  return 0x93c5fd;
}

function abilityStatusLabel(source: PlayerHudSource, id: string): string {
  const bindingName = heroAbilityBindingForActor(source.defs, source.player, id)?.name;
  const status = source.defs.statuses.tryGet(id);
  const kind = status?.kind ? ` · ${status.kind}` : '';
  const duration = status?.durationMs !== undefined ? ` · ${formatDuration(status.durationMs)}` : '';
  return `${bindingName ?? id.replace(/_/g, ' ')}${kind}${duration}`;
}

function abilityEffectDescription(source: PlayerHudSource, ability: AbilityDef | undefined): string {
  if (!ability) return 'Эффект недоступен в текущем наборе.';
  const effects: string[] = [];
  if (ability.baseAmount > 0) {
    effects.push(`урон ${ability.baseAmount} · ${ability.damageType}${ability.element ? ` / ${ability.element}` : ''}`);
  }
  if (ability.healAmount) effects.push(`лечение ${ability.healAmount}`);
  if (ability.appliesStatusIds?.length) effects.push(`статусы: ${ability.appliesStatusIds.map((id) => abilityStatusLabel(source, id)).join(', ')}`);
  if (ability.selfStatusIds?.length) effects.push(`баффы: ${ability.selfStatusIds.map((id) => abilityStatusLabel(source, id)).join(', ')}`);
  if (ability.cleanseStatusIds?.length) effects.push(`снятие: ${ability.cleanseStatusIds.map((id) => abilityStatusLabel(source, id)).join(', ')}`);
  if (ability.summon?.length) {
    effects.push(`призыв: ${ability.summon.map((spec) => source.defs.actors.tryGet(spec.defId)?.name ?? spec.defId).join(', ')}`);
  }
  if (ability.knockback) effects.push('отбрасывание');
  if (ability.pull) effects.push('притяжение');
  if (effects.length) return effects.join(' · ');
  const mechanic = heroAbilityBindingForActor(source.defs, source.player, ability.id)?.mechanic;
  return mechanic ? `Механика: ${mechanic.replace(/_/g, ' ')}` : 'Автоматический эффект по canonical ability definition.';
}

function passivePresentation(
  source: PlayerHudSource,
  id: string,
  ability: AbilityDef | undefined,
  candidate?: CooldownCandidate,
): Pick<PlayerPassiveView, 'icon' | 'color' | 'description' | 'details'> {
  const { player, defs } = source;
  const binding = heroAbilityBindingForActor(defs, player, id);
  const icon = abilityIcon(ability);
  const details: string[] = [];
  if (ability?.cooldownMs !== undefined) details.push(`Перезарядка: ${formatDuration(ability.cooldownMs)}`);
  if (ability && ability.baseAmount > 0) details.push(`Урон: ${ability.baseAmount} · ${ability.damageType}${ability.element ? ` / ${ability.element}` : ''}`);
  if (ability?.range !== undefined) details.push(`Дальность: ${ability.range}`);
  if (ability?.areaRadius !== undefined) details.push(`Радиус: ${ability.areaRadius}`);
  const trigger = candidate?.trigger ?? binding?.trigger;
  if (trigger) details.push(`Автокаст: ${triggerLabel(trigger)}`);
  if (candidate?.level !== undefined) details.push(`Уровень: ${candidate.level}`);
  return {
    icon,
    color: abilityColor(ability, icon),
    description: ability ? abilityEffectDescription(source, ability) : binding?.mechanic?.replace(/_/g, ' ') ?? 'Пассивный эффект из owned kit.',
    details,
  };
}

function passiveViews(source: PlayerHudSource, nowMs: number): PlayerPassiveView[] {
  const { player, defs } = source;
  const views = new Map<string, PlayerPassiveView>();
  for (const ability of heroProgressionView(source)?.abilities ?? []) {
    if (ability.slot !== 'passive' || ability.effectiveLevel <= 0) continue;
    const binding = heroAbilityBindingForActor(defs, player, ability.id);
    // As with cooldowns, never present an unimplemented design binding as live.
    if (!binding || binding.combat === false) continue;
    const definition = resolveHeroAbilityDef(defs, player, ability.id);
    views.set(ability.id, {
      id: ability.id,
      label: abilityLabel(source, ability.id, ability.id),
      level: ability.effectiveLevel,
      kind: 'passive',
      ...passivePresentation(source, ability.id, definition),
    });
  }
  // Owned skill passives carry their folded current-level modifiers in the
  // canonical skillset state. Automatic skills without passives stay out.
  for (const [id, state] of Object.entries(player.components.skillset?.skills ?? {})) {
    if (state.passive === undefined || views.has(id)) continue;
    const definition = resolveHeroAbilityDef(defs, player, defs.skills.tryGet(id)?.abilityId ?? id);
    views.set(id, {
      id, label: id.replace(/_/g, ' '), level: state.level, kind: 'passive',
      ...passivePresentation(source, id, definition),
    });
  }
  // Non-basic automatic abilities are presented as icon passives, not text buttons.
  for (const candidate of cooldownCandidates(source)) {
    if (candidate.slot === 'basic') continue;
    const definition = resolveHeroAbilityDef(defs, player, candidate.id);
    if (!definition || !isAutomaticCandidate(candidate, definition)) continue;
    const cooldown = cooldownViewForCandidate(source, candidate, nowMs);
    if (!cooldown) continue;
    const presentation = passivePresentation(source, candidate.id, definition, candidate);
    const previous = views.get(candidate.id);
    views.set(candidate.id, {
      id: candidate.id,
      label: previous && previous.label !== candidate.id ? previous.label : candidate.label,
      level: previous?.level ?? candidate.level ?? 1,
      ...presentation,
      kind: 'auto-cast',
      cooldown,
    });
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
    passives: passiveViews(source, nowMs),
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
