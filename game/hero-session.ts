// Session-level hero selection and progression adapters. No DOM in this module.

import type { MapSession } from './map-session.js';
import type { HeroClassId } from '../engine/core/hero_abilities.js';
import { createHeroAbilityComponent, heroKitById } from '../engine/core/hero_abilities.js';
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
import { HERO_KITS } from './content/hero-kits.js';
import { heroClassInfo, heroKitsForClass } from './content/hero-classes.js';

export interface ApplyHeroClassOptions {
  /** Reset an existing run's progression when starting a genuinely new class/run. */
  reset?: boolean;
}

/** Select a base class and its currently available kit before simulation starts. */
export function applyHeroClassToSession(
  session: MapSession,
  heroClass: HeroClassId,
  subclassId?: string,
  options: ApplyHeroClassOptions = {},
) {
  const classInfo = heroClassInfo(heroClass);
  const kit = heroKitById(session.defs, subclassId ?? classInfo.baseKitId);
  if (!kit || kit.hero !== heroClass) throw new Error(`kit '${subclassId ?? classInfo.baseKitId}' does not belong to '${heroClass}'`);
  if (options.reset !== false) delete session.player.components.heroProgression;
  session.player.components.heroAbilities = createHeroAbilityComponent({ heroClass, subclassId: kit.id });
  const component = ensureHeroProgression(session.player, session.defs, heroClass, kit.id);
  component.heroClass = heroClass;
  component.subclassId = kit.id;
  recomputeHeroStats(session.player, component);
  return component;
}

/** Attach progression to an old hero save without changing its existing actor stats. */
export function ensureSessionHeroProgression(session: MapSession) {
  const hero = session.player.components.heroAbilities;
  if (!hero?.heroClass || !hero.subclassId) return undefined;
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
  subclassId: string;
  subclassName: string;
  level: number;
  maxLevel: number;
  xp: number;
  xpThreshold: number;
  xpToNext: number;
  kitLevel: number;
  pendingStatChoices: number[];
  statChoices: Array<{ level: number; stat: HeroStatId }>;
  stats: { attack: number; defense: number; speed: number };
  statIncrements: Record<HeroStatId, number>;
  ascended: boolean;
  ascensionName?: string;
  abilities: Array<{ id: string; slot: 'passive' | 'short' | 'ultimate'; level: number; effectiveLevel: number }>;
}

/** Serializable read model used by the HUD, menu reference and browser diagnostics. */
export function heroProgressionView(session: MapSession, ascensionName?: string): HeroProgressionView | undefined {
  const component = session.player.components.heroProgression;
  const hero = session.player.components.heroAbilities;
  if (!component || !hero?.heroClass || !hero.subclassId) return undefined;
  const kit = heroKitById(session.defs, hero.subclassId);
  if (!kit) return undefined;
  const abilities = [
    { id: kit.passiveId, slot: 'passive' as const },
    { id: kit.shortIds[0], slot: 'short' as const },
    { id: kit.shortIds[1], slot: 'short' as const },
    { id: kit.ultimateId, slot: 'ultimate' as const },
  ].map((ability) => ({
    ...ability,
    level: component.abilityLevels[ability.id] ?? 0,
    effectiveLevel: heroEffectiveAbilityLevel(session.player, ability.id, session.defs) ?? 0,
  }));
  return {
    classId: component.heroClass,
    className: heroClassInfo(component.heroClass).name,
    subclassId: kit.id,
    subclassName: kit.name,
    level: component.level,
    maxLevel: HERO_MAX_LEVEL,
    xp: component.xp,
    xpThreshold: heroXpThreshold(component.level),
    xpToNext: component.level < HERO_MAX_LEVEL ? heroXpCost(component.level) : 0,
    kitLevel: heroKitLevel(component),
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
export function heroHudLines(session: MapSession): Array<[string, string]> {
  const view = heroProgressionView(session);
  if (!view) return [];
  const xp = view.level >= view.maxLevel
    ? 'MAX'
    : `${Math.max(0, view.xp - view.xpThreshold)} / ${view.xpToNext}`;
  const pending = view.pendingStatChoices.length > 0 ? ` ·choice ${view.pendingStatChoices.length}` : '';
  return [
    ['Уровень', `${view.level} / ${view.maxLevel}${pending}`],
    ['XP', xp],
    ['Класс', `${view.className} · ${view.subclassName}`],
    ['Набор', `kit ${view.kitLevel}${view.ascended ? ' · Трансцендент' : ''}`],
    ['Атака / защита / скорость', `${view.stats.attack} / ${view.stats.defense} / ${view.stats.speed.toFixed(2)}`],
  ];
}

/** Authored stat-choice levels are exported for menu/reference rendering. */
export const HERO_MANUAL_STAT_LEVELS = HERO_STAT_CHOICE_LEVELS;
export const HERO_ROSTER_KITS = HERO_KITS;
export function heroClassKits(heroClass: HeroClassId) {
  return heroKitsForClass(heroClass);
}
