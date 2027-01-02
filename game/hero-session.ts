// Session-level hero selection and progression adapters. No DOM in this module.

import type { MapSession } from './map-session.js';
import type { Actor } from '../engine/sim/actor.js';
import type { DefinitionSet } from '../engine/core/definitions.js';
import type { HeroClassId } from '../engine/core/hero_abilities.js';
import { createHeroAbilityComponent, heroBaseKitForClass, heroKitById } from '../engine/core/hero_abilities.js';
import {
  HERO_CLASS_STAT_INCREMENTS,
  HERO_MAX_LEVEL,
  HERO_STAT_CHOICE_LEVELS,
  heroKitLevel,
  heroXpCost,
  heroXpThreshold,
  type HeroStatId,
} from '../engine/core/hero_progression.js';
import {
  chooseHeroStat,
  ensureHeroProgression,
  heroEffectiveAbilityLevel,
  isHeroAscended,
  recomputeHeroStats,
} from '../engine/sim/hero-progression.js';
import { changeHeroSubclass, type HeroClassChangeResult } from '../engine/sim/hero-scheduler.js';
import { resetHeroEncounterState } from '../engine/sim/hero-passives.js';
import { HERO_KITS } from './content/hero-kits.js';
import { heroClassInfo, heroKitsForClass } from './content/hero-classes.js';

export interface ApplyHeroClassOptions {
  /** Reset an existing run's progression when starting a genuinely new class/run. */
  reset?: boolean;
}

/** Structural session subset shared by map and retained field hero views. */
export interface HeroProgressionSource {
  player: Actor;
  defs: DefinitionSet;
}

/**
 * Select a base class, optionally with an explicitly selected subclass. Omitting
 * the subclass is the normal starting state; it never falls back to a free kit.
 */
export function applyHeroClassToSession(
  session: MapSession,
  heroClass: HeroClassId,
  subclassId?: string,
  options: ApplyHeroClassOptions = {},
) {
  heroClassInfo(heroClass);
  const kit = subclassId === undefined ? undefined : heroKitById(session.defs, subclassId);
  if (subclassId !== undefined && (!kit || kit.hero !== heroClass)) {
    throw new Error(`kit '${subclassId}' does not belong to '${heroClass}'`);
  }
  const previousHero = session.player.components.heroAbilities;
  if (options.reset !== false) {
    delete session.player.components.heroProgression;
    resetHeroEncounterState(session.player);
  }
  const nextHero = createHeroAbilityComponent({
    heroClass,
    ...(kit ? { subclassId: kit.id } : {}),
  });
  if (options.reset === false && previousHero?.heroClass === heroClass) {
    nextHero.ownedSubclassIds = [...new Set([
      ...(previousHero.ownedSubclassIds ?? []),
      ...(previousHero.subclassId ? [previousHero.subclassId] : []),
      ...(kit ? [kit.id] : []),
    ])].sort((a, b) => a.localeCompare(b));
  }
  session.player.components.heroAbilities = nextHero;
  const component = ensureHeroProgression(session.player, session.defs, heroClass, kit?.id);
  component.heroClass = heroClass;
  if (kit) component.subclassId = kit.id;
  else delete component.subclassId;
  recomputeHeroStats(session.player, component);
  return component;
}

/** Attach progression to an old hero save without changing its existing actor stats. */
export function ensureSessionHeroProgression(session: MapSession) {
  const hero = session.player.components.heroAbilities;
  if (!hero?.heroClass) return undefined;
  return ensureHeroProgression(session.player, session.defs, hero.heroClass, hero.subclassId);
}

/** Change only the current kit; the scheduler performs the current-only level reset. */
export function changeSessionSubclass(session: MapSession, subclassId: string): HeroClassChangeResult {
  return changeHeroSubclass(session.player, session.defs, subclassId);
}

export function chooseSessionStat(session: MapSession, stat: HeroStatId): boolean {
  return chooseHeroStat(session.player, stat);
}

export interface HeroProgressionView {
  classId: HeroClassId;
  className: string;
  /** Absent for a base-class-only hero. */
  subclassId?: string;
  subclassName?: string;
  /** Present for the separate base-class 1+2+1 loadout. */
  baseKitId?: string;
  baseKitName?: string;
  level: number;
  maxLevel: number;
  xp: number;
  xpThreshold: number;
  xpToNext: number;
  /** Present only while a subclass kit is current. */
  kitLevel?: number;
  pendingStatChoices: number[];
  statChoices: Array<{ level: number; stat: HeroStatId }>;
  stats: { attack: number; defense: number; speed: number };
  statIncrements: Record<HeroStatId, number>;
  ascended: boolean;
  ascensionName?: string;
  /** Current subclass abilities, or the separate base-class kit when base-only. */
  abilities: Array<{ id: string; slot: 'passive' | 'short' | 'ultimate'; level: number; effectiveLevel: number }>;
}

/** Serializable read model used by the HUD, menu reference and browser diagnostics. */
export function heroProgressionView(session: HeroProgressionSource, ascensionName?: string): HeroProgressionView | undefined {
  const component = session.player.components.heroProgression;
  const hero = session.player.components.heroAbilities;
  if (!component || !hero?.heroClass) return undefined;
  const kit = hero.subclassId === undefined ? undefined : heroKitById(session.defs, hero.subclassId);
  if (hero.subclassId !== undefined && !kit) return undefined;
  const baseKit = kit ? undefined : heroBaseKitForClass(session.defs, hero.heroClass);
  const displayedKit = kit ?? baseKit;
  const abilities = displayedKit ? [
    { id: displayedKit.passiveId, slot: 'passive' as const },
    { id: displayedKit.shortIds[0], slot: 'short' as const },
    { id: displayedKit.shortIds[1], slot: 'short' as const },
    { id: displayedKit.ultimateId, slot: 'ultimate' as const },
  ].map((ability) => ({
    ...ability,
    level: component.abilityLevels[ability.id] ?? 0,
    effectiveLevel: heroEffectiveAbilityLevel(session.player, ability.id, session.defs) ?? 0,
  })) : [];
  return {
    classId: component.heroClass,
    className: heroClassInfo(component.heroClass).name,
    ...(kit ? { subclassId: kit.id, subclassName: kit.name, kitLevel: heroKitLevel(component) } : {}),
    ...(baseKit ? { baseKitId: baseKit.id, baseKitName: baseKit.name } : {}),
    level: component.level,
    maxLevel: HERO_MAX_LEVEL,
    xp: component.xp,
    xpThreshold: heroXpThreshold(component.level),
    xpToNext: component.level < HERO_MAX_LEVEL ? heroXpCost(component.level) : 0,
    pendingStatChoices: [...component.pendingStatChoices],
    statChoices: component.statChoices.map((choice) => ({ ...choice })),
    stats: {
      attack: session.player.stats.attack,
      defense: session.player.stats.defense,
      speed: session.player.speed,
    },
    statIncrements: { ...HERO_CLASS_STAT_INCREMENTS[component.heroClass] },
    ascended: isHeroAscended(session.player),
    ...(ascensionName ? { ascensionName } : {}),
    abilities,
  };
}

/** Compact HUD rows; the existing renderer remains the sole view-model source. */
export function heroHudLines(session: HeroProgressionSource): Array<[string, string]> {
  const view = heroProgressionView(session);
  if (!view) return [];
  const xp = view.level >= view.maxLevel
    ? 'MAX'
    : `${Math.max(0, view.xp - view.xpThreshold)} / ${view.xpToNext}`;
  const pending = view.pendingStatChoices.length > 0 ? ` ·choice ${view.pendingStatChoices.length}` : '';
  return [
    ['Уровень', `${view.level} / ${view.maxLevel}${pending}`],
    ['XP', xp],
    ['Класс', view.subclassName ? `${view.className} · ${view.subclassName}` : view.className],
    ...(view.kitLevel !== undefined
      ? [['Набор', `kit ${view.kitLevel}${view.ascended ? ' · Трансцендент' : ''}`] as [string, string]]
      : []),
    ['Атака / защита / скорость', `${view.stats.attack} / ${view.stats.defense} / ${view.stats.speed.toFixed(2)}`],
  ];
}

/** Authored stat-choice levels are exported for menu/reference rendering. */
export const HERO_MANUAL_STAT_LEVELS = HERO_STAT_CHOICE_LEVELS;
export const HERO_ROSTER_KITS = HERO_KITS;
export function heroClassKits(heroClass: HeroClassId) {
  return heroKitsForClass(heroClass);
}
