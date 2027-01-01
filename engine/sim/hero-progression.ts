// Mutable hero progression state, kept separate from rendering and menu code.
// All ability membership still comes from the immutable hero-kit definitions.

import type { Actor } from './actor.js';
import type { DefinitionSet } from '../core/definitions.js';
import {
  HERO_ASCENSION_LEVEL,
  HERO_CLASS_STAT_INCREMENTS,
  HERO_MAX_LEVEL,
  HERO_STAT_CHOICE_LEVELS,
  HERO_STAT_IDS,
  HERO_XP_REWARDS,
  heroAbilityTierAtLevel,
  heroKitLevel,
  heroXpCost,
  heroXpThreshold,
  normalizeHeroXp,
  type HeroProgressionComponent,
  type HeroStatId,
  type HeroXpGain,
} from '../core/hero_progression.js';
import {
  createHeroAbilityComponent,
  heroKitById,
  type HeroClassId,
  type HeroKitDefinition,
} from '../core/hero_abilities.js';
import { isAlive } from './actor.js';

function finiteNonNegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be finite and non-negative`);
  return value;
}

function kitFor(actor: Actor, defs: Pick<DefinitionSet, 'heroKits'>): HeroKitDefinition | undefined {
  return heroKitById(defs, actor.components.heroAbilities?.subclassId);
}

function setAbilityLevel(component: HeroProgressionComponent, abilityId: string, level: number): void {
  if (level > 0) component.abilityLevels[abilityId] = level;
  else delete component.abilityLevels[abilityId];
}

/** Recompute actor stats from the immutable base and the manually chosen increments. */
export function recomputeHeroStats(actor: Actor, component = actor.components.heroProgression): void {
  if (!component) return;
  const increments = HERO_CLASS_STAT_INCREMENTS[component.heroClass];
  const totals = { ...component.baseStats };
  for (const choice of component.statChoices) {
    const increment = increments[choice.stat];
    if (increment === undefined) continue;
    totals[choice.stat] += increment;
  }
  actor.stats.attack = totals.attack;
  actor.stats.defense = totals.defense;
  actor.speed = totals.speed;
}

/**
 * Synchronize actual ability levels for the current kit. Other kits' passives are
 * intentionally left alone: they remain owned after a subclass change.
 */
export function syncHeroProgression(actor: Actor, defs: Pick<DefinitionSet, 'heroKits'>): void {
  const component = actor.components.heroProgression;
  const kit = kitFor(actor, defs);
  if (!component || !kit) return;
  const level = heroKitLevel(component);
  // The current kit is authoritative. In particular, switching back to an owned
  // kit starts that kit at its base passive instead of restoring an old tier.
  setAbilityLevel(component, kit.passiveId, heroAbilityTierAtLevel('passive', level));
  setAbilityLevel(component, kit.shortIds[0], heroAbilityTierAtLevel('first', level));
  setAbilityLevel(component, kit.shortIds[1], heroAbilityTierAtLevel('second', level));
  setAbilityLevel(component, kit.ultimateId, heroAbilityTierAtLevel('ultimate', level));
  if (component.level >= HERO_ASCENSION_LEVEL && component.ascensionKitId === undefined) {
    component.ascensionKitId = kit.id;
  }
  recomputeHeroStats(actor, component);
}

/**
 * Attach/initialize progression for a hero actor. Existing components are normalized
 * rather than reset, which is important for v2 save migration and room transitions.
 */
export function ensureHeroProgression(
  actor: Actor,
  defs: Pick<DefinitionSet, 'heroKits'>,
  heroClass?: HeroClassId,
  subclassId?: string,
): HeroProgressionComponent {
  let hero = actor.components.heroAbilities;
  if (hero && (heroClass === undefined || heroClass === hero.heroClass)
    && subclassId !== undefined && hero.subclassId !== subclassId) {
    // The initializer also accepts an explicit subclass selection. Use the same
    // current-kit reset boundary as changeHeroSubclass instead of silently
    // ignoring the requested id when the broad class is unchanged.
    const previousSubclassId = hero.subclassId;
    const kit = heroKitById(defs, subclassId);
    if (!previousSubclassId || !kit || kit.hero !== hero.heroClass) {
      throw new Error('ensureHeroProgression: a valid hero class and subclass are required');
    }
    hero.subclassId = kit.id;
    hero.activeAbilityIds = [...kit.shortIds, kit.ultimateId];
    hero.ownedSubclassIds = [...new Set([
      ...(hero.ownedSubclassIds ?? []),
      ...(previousSubclassId ? [previousSubclassId] : []),
      kit.id,
    ])].sort((a, b) => a.localeCompare(b));
    if (actor.components.heroProgression) {
      resetHeroProgressionForSubclass(actor, defs, previousSubclassId, kit.id);
    }
  } else if (!hero || (heroClass !== undefined && hero.heroClass !== heroClass)) {
    const classId = heroClass ?? hero?.heroClass;
    const kitId = subclassId ?? hero?.subclassId;
    const kit = heroKitById(defs, kitId);
    if (!classId || !kit || kit.hero !== classId) {
      throw new Error('ensureHeroProgression: a valid hero class and subclass are required');
    }
    hero = createHeroAbilityComponent({ heroClass: classId, subclassId: kit.id });
    actor.components.heroAbilities = hero;
  }
  const kit = heroKitById(defs, hero.subclassId);
  if (!kit || kit.hero !== hero.heroClass) throw new Error('ensureHeroProgression: invalid current kit');
  let component = actor.components.heroProgression;
  if (!component) {
    component = {
      heroClass: hero.heroClass!,
      subclassId: kit.id,
      level: 1,
      xp: 0,
      kitStartLevel: 1,
      abilityLevels: {},
      statChoices: [],
      pendingStatChoices: [],
      baseStats: {
        attack: finiteNonNegative(actor.stats.attack, 'attack'),
        defense: finiteNonNegative(actor.stats.defense, 'defense'),
        speed: finiteNonNegative(actor.speed, 'speed'),
      },
    };
    actor.components.heroProgression = component;
  }
  normalizeHeroProgression(component, actor);
  // A legacy actor can have a hero component but no progression component. Its
  // existing active kits remain legacy until this component is explicitly attached;
  // newly attached progression starts at the authored level-1 passive.
  syncHeroProgression(actor, defs);
  return component;
}

/** Normalize untrusted/old serialized progression without granting extra choices. */
export function normalizeHeroProgression(
  component: HeroProgressionComponent,
  actor?: Actor,
): HeroProgressionComponent {
  component.level = Math.max(1, Math.min(HERO_MAX_LEVEL, Math.floor(Number(component.level) || 1)));
  component.xp = normalizeHeroXp(Number.isFinite(component.xp) ? component.xp : 0);
  component.kitStartLevel = Math.max(1, Math.min(component.level, Math.floor(Number(component.kitStartLevel) || 1)));
  if (!component.abilityLevels || typeof component.abilityLevels !== 'object' || Array.isArray(component.abilityLevels)) {
    component.abilityLevels = {};
  }
  for (const [id, value] of Object.entries(component.abilityLevels)) {
    const level = Math.floor(Number(value));
    if (!Number.isFinite(level) || level <= 0) delete component.abilityLevels[id];
    else component.abilityLevels[id] = Math.min(level, 5);
  }
  if (!Array.isArray(component.statChoices)) component.statChoices = [];
  const uniqueChoices = new Map<number, { level: number; stat: HeroStatId }>();
  for (const choice of component.statChoices) {
    if (!choice || !HERO_STAT_CHOICE_LEVELS.includes(choice.level as never)
      || !HERO_STAT_IDS.includes(choice.stat) || uniqueChoices.has(choice.level)) continue;
    uniqueChoices.set(choice.level, { level: choice.level, stat: choice.stat });
  }
  component.statChoices = [...uniqueChoices.values()].sort((a, b) => a.level - b.level);
  const chosenLevels = new Set(component.statChoices.map((choice) => choice.level));
  if (!Array.isArray(component.pendingStatChoices)) component.pendingStatChoices = [];
  component.pendingStatChoices = [...new Set(component.pendingStatChoices)]
    .filter((level) => HERO_STAT_CHOICE_LEVELS.includes(level as never)
      && level <= component.level && !chosenLevels.has(level))
    .sort((a, b) => a - b);
  const base = component.baseStats;
  component.baseStats = {
    attack: finiteNonNegative(Number(base?.attack ?? actor?.stats.attack ?? 0), 'attack'),
    defense: finiteNonNegative(Number(base?.defense ?? actor?.stats.defense ?? 0), 'defense'),
    speed: finiteNonNegative(Number(base?.speed ?? actor?.speed ?? 0), 'speed'),
  };
  if (component.ascensionKitId !== undefined && typeof component.ascensionKitId !== 'string') {
    delete component.ascensionKitId;
  }
  return component;
}

/**
 * Add XP and advance through every threshold crossed. Stat choices are queued one
 * per listed hero level; they are never awarded automatically.
 */
export function gainHeroXp(
  actor: Actor,
  defs: Pick<DefinitionSet, 'heroKits'>,
  amount: number,
): HeroXpGain {
  const component = actor.components.heroProgression;
  if (!component) return { ok: false, reason: 'hero progression is not attached', amount: 0, levelsGained: 0, level: 0, xp: 0, pendingStatChoices: [] };
  finiteNonNegative(amount, 'XP amount');
  const before = component.level;
  component.xp = normalizeHeroXp(component.xp + amount);
  while (component.level < HERO_MAX_LEVEL && component.xp >= heroXpThreshold(component.level + 1)) {
    component.level += 1;
    if (HERO_STAT_CHOICE_LEVELS.includes(component.level as never)
      && !component.statChoices.some((choice) => choice.level === component.level)
      && !component.pendingStatChoices.includes(component.level)) {
      component.pendingStatChoices.push(component.level);
    }
  }
  component.pendingStatChoices.sort((a, b) => a - b);
  syncHeroProgression(actor, defs);
  return {
    ok: true,
    amount,
    levelsGained: component.level - before,
    level: component.level,
    xp: component.xp,
    pendingStatChoices: [...component.pendingStatChoices],
  };
}

/** Apply exactly one queued manual base-stat choice. */
export function chooseHeroStat(actor: Actor, stat: HeroStatId): boolean {
  const component = actor.components.heroProgression;
  if (!component || !HERO_STAT_IDS.includes(stat) || component.pendingStatChoices.length === 0) return false;
  const level = component.pendingStatChoices[0];
  if (component.statChoices.some((choice) => choice.level === level)) {
    component.pendingStatChoices.shift();
    return chooseHeroStat(actor, stat);
  }
  component.statChoices.push({ level, stat });
  component.pendingStatChoices.shift();
  recomputeHeroStats(actor, component);
  return true;
}

/** Current-only subclass reset: old active tiers are discarded and the new kit starts at base. */
export function resetHeroProgressionForSubclass(
  actor: Actor,
  defs: Pick<DefinitionSet, 'heroKits'>,
  previousSubclassId: string | undefined,
  nextSubclassId: string,
): void {
  const component = actor.components.heroProgression;
  if (!component) return;
  const previous = heroKitById(defs, previousSubclassId);
  const next = heroKitById(defs, nextSubclassId);
  if (!next) return;
  if (previousSubclassId === nextSubclassId) {
    // Selecting the already-current kit is not a subclass switch and must not
    // erase progress or move kitStartLevel forward.
    component.subclassId = next.id;
    syncHeroProgression(actor, defs);
    return;
  }
  if (previous) {
    for (const id of [...previous.shortIds, previous.ultimateId]) delete component.abilityLevels[id];
  }
  // A newly selected active kit always starts at kit level 1, including a kit
  // whose passive was owned during an earlier selection. Passive membership is
  // separate from the current kit's authored tier.
  for (const id of [...next.shortIds, next.ultimateId]) delete component.abilityLevels[id];
  setAbilityLevel(component, next.passiveId, 1);
  component.subclassId = next.id;
  component.kitStartLevel = component.level;
  syncHeroProgression(actor, defs);
}

/** True only for the current kit's level-30 ascension transformation. */
export function isHeroAscended(actor: Actor): boolean {
  const component = actor.components.heroProgression;
  const hero = actor.components.heroAbilities;
  return component !== undefined && hero?.subclassId !== undefined
    && component.level >= HERO_ASCENSION_LEVEL
    && component.ascensionKitId === hero.subclassId;
}

/**
 * Effective authored tier, including the level-30 +1 strengthening for current-kit
 * abilities. `defs` lets callers exclude passives owned by an older kit; the optional
 * argument preserves the original helper API for current-kit-only callers.
 */
export function heroEffectiveAbilityLevel(
  actor: Actor,
  abilityId: string,
  defs?: Pick<DefinitionSet, 'heroKits'>,
): number | undefined {
  const component = actor.components.heroProgression;
  if (!component) return undefined;
  const actual = component.abilityLevels[abilityId] ?? 0;
  if (actual <= 0) return 0;
  if (defs) {
    const kit = heroKitById(defs, actor.components.heroAbilities?.subclassId);
    const currentIds = kit ? [kit.passiveId, ...kit.shortIds, kit.ultimateId] : [];
    if (!currentIds.includes(abilityId)) return actual;
  }
  return actual + (isHeroAscended(actor) ? 1 : 0);
}

/** Release reward classification for an enemy killed by the player's side. */
export function heroEnemyXp(target: Actor): number {
  if (target.team !== 'enemy') return 0;
  if (target.kind === 'boss') return HERO_XP_REWARDS.boss;
  if (target.kind === 'elite') return HERO_XP_REWARDS.elite;
  if (target.kind === 'minion' || target.kind === 'enemy') return HERO_XP_REWARDS.ordinary;
  return 0;
}

/** Award one kill through the same XP/level/stat-choice path as any other reward. */
export function rewardHeroEnemyKill(
  actor: Actor,
  defs: Pick<DefinitionSet, 'heroKits'>,
  target: Actor,
): HeroXpGain | undefined {
  if (!actor.components.heroProgression || !isAlive(actor) || target.alive) return undefined;
  const amount = heroEnemyXp(target);
  if (amount <= 0) return undefined;
  return gainHeroXp(actor, defs, amount);
}
