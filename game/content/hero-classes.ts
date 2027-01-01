// Browser-facing class metadata and data-only ascension presentation.
// Gameplay balance remains in engine/core/hero_progression.ts and the kit roster.

import type { Actor } from '../../engine/sim/actor.js';
import type { EnemyPartDef, EnemyPartShape } from '../../engine/core/assembly.js';
import type { HeroClassId } from '../../engine/core/hero_abilities.js';
import { HERO_KITS } from './hero-kits.js';
import { SUBCLASS_UNLOCK_REQUIREMENTS } from './subclass-unlocks.js';
import { isHeroAscended } from '../../engine/sim/hero-progression.js';

export interface HeroClassInfo {
  id: HeroClassId;
  name: string;
  description: string;
  color: string;
}

/** The four base classes are always available; none of them is a subclass kit. */
export const HERO_CLASSES: readonly HeroClassInfo[] = [
  {
    id: 'warrior', name: 'Воин', color: '#f59e0b',
    description: 'Близкий бой, давление и защита. Начинаешь базовым классом; сабклассы — за достижения.',
  },
  {
    id: 'rogue', name: 'Вор', color: '#a78bfa',
    description: 'Мобильность, контроль и точечные атаки. Начинаешь базовым классом; сабклассы — за достижения.',
  },
  {
    id: 'mage', name: 'Маг', color: '#38bdf8',
    description: 'Стихии, дистанционный урон и автоматические заклинания. Начинаешь базовым классом; сабклассы — за достижения.',
  },
  {
    id: 'demonologist', name: 'Демонолог', color: '#fb7185',
    description: 'Призывы, трупы и демонические способности. Начинаешь базовым классом; сабклассы — за достижения.',
  },
] as const;

export function heroClassInfo(id: HeroClassId): HeroClassInfo {
  const info = HERO_CLASSES.find((candidate) => candidate.id === id);
  if (!info) throw new Error(`unknown hero class '${id}'`);
  return info;
}

export function heroKitsForClass(id: HeroClassId) {
  return HERO_KITS.filter((kit) => kit.hero === id);
}

export function isSubclassKit(kitId: string): boolean {
  return HERO_KITS.some((kit) => kit.id === kitId);
}

/** Persistent meta-profile is separate from the v2 run snapshot. */
export interface HeroMetaProfile {
  version: 1;
  achievements: string[];
  /** Explicitly earned subclass kits. Kill-counter achievements use the same gate. */
  unlockedSubclassIds: string[];
  /** Qualifying unique-mob/named-boss kills, keyed by subclass kit id. */
  subclassKills: Record<string, number>;
}

export const HERO_META_STORAGE_KEY = 'polydungeon.hero-profile.v1';

export function createHeroMetaProfile(): HeroMetaProfile {
  return { version: 1, achievements: [], unlockedSubclassIds: [], subclassKills: {} };
}

export function normalizeHeroMetaProfile(value: unknown): HeroMetaProfile {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Partial<HeroMetaProfile>
    : {};
  const strings = (input: unknown): string[] => Array.isArray(input)
    ? [...new Set(input.filter((item): item is string => typeof item === 'string' && item.length > 0))]
    : [];
  const subclassKills: Record<string, number> = {};
  const savedKills = source.subclassKills && typeof source.subclassKills === 'object'
    && !Array.isArray(source.subclassKills)
    ? source.subclassKills
    : {};
  for (const [kitId, value] of Object.entries(savedKills).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isSubclassKit(kitId) || typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
    const requirement = SUBCLASS_UNLOCK_REQUIREMENTS.find((candidate) => candidate.subclassId === kitId);
    const cap = requirement?.requiredKills ?? Number.MAX_SAFE_INTEGER;
    subclassKills[kitId] = Math.min(cap, Math.floor(value));
  }
  const unlockedSubclassIds = strings(source.unlockedSubclassIds).filter(isSubclassKit);
  // A counter that reached its authored threshold is itself an earned achievement.
  // This also repairs a profile if a browser closed between the kill and the explicit
  // unlockedSubclassIds write. Fresh profiles have no counters and grant nothing.
  for (const requirement of SUBCLASS_UNLOCK_REQUIREMENTS) {
    if ((subclassKills[requirement.subclassId] ?? 0) >= requirement.requiredKills
      && !unlockedSubclassIds.includes(requirement.subclassId)) {
      unlockedSubclassIds.push(requirement.subclassId);
    }
  }
  return {
    version: 1,
    achievements: strings(source.achievements),
    unlockedSubclassIds,
    subclassKills,
  };
}

export function isHeroKitUnlocked(profile: HeroMetaProfile, kitId: string): boolean {
  return isSubclassKit(kitId) && profile.unlockedSubclassIds.includes(kitId);
}

/**
 * Record an explicit achievement and, when content supplies a subclass reward,
 * unlock it. Gameplay kill counters use recordSubclassKill in hero-unlocks.ts;
 * this lower-level API remains useful for migrations and debug achievements.
 */
export function recordHeroAchievement(
  profile: HeroMetaProfile,
  achievementId: string,
  subclassId?: string,
): HeroMetaProfile {
  if (!achievementId) return profile;
  const next = normalizeHeroMetaProfile(profile);
  if (!next.achievements.includes(achievementId)) next.achievements.push(achievementId);
  if (subclassId && isSubclassKit(subclassId)
    && !next.unlockedSubclassIds.includes(subclassId)) {
    next.unlockedSubclassIds.push(subclassId);
  }
  return next;
}

export interface HeroMetaStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): HeroMetaStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function loadHeroMetaProfile(storage: HeroMetaStorage | undefined = defaultStorage()): HeroMetaProfile {
  if (!storage) return createHeroMetaProfile();
  try {
    const raw = storage.getItem(HERO_META_STORAGE_KEY);
    return raw ? normalizeHeroMetaProfile(JSON.parse(raw)) : createHeroMetaProfile();
  } catch {
    return createHeroMetaProfile();
  }
}

export function saveHeroMetaProfile(
  profile: HeroMetaProfile,
  storage: HeroMetaStorage | undefined = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(HERO_META_STORAGE_KEY, JSON.stringify(normalizeHeroMetaProfile(profile)));
    return true;
  } catch {
    return false;
  }
}

interface AscensionTheme {
  name: string;
  color: number;
}

/**
 * PROVISIONAL visual primitives, not approved final art direction. They make the
 * subclass-themed mesh inspectable while exact visual details remain design inputs.
 */
const ASCENSION_THEMES: Readonly<Record<string, AscensionTheme>> = {
  war_berserk: { name: 'Эпицентр ярости', color: 0xef4444 },
  war_guard: { name: 'Живой форт', color: 0x94a3b8 },
  war_paladin: { name: 'Священный алтарь', color: 0xfde047 },
  war_axe: { name: 'Топорный круговорот', color: 0xf97316 },
  rog_assassin: { name: 'Теневой двойник', color: 0x8b5cf6 },
  rog_ranger: { name: 'Ловчий контур', color: 0x84cc16 },
  rog_tamer: { name: 'Командная стая', color: 0x22c55e },
  rog_archer: { name: 'Перекрёстный контур', color: 0x2dd4bf },
  mag_elements: { name: 'Паровой круговорот', color: 0x67e8f9 },
  mag_light: { name: 'Световой хор', color: 0xfef08a },
  mag_dark: { name: 'Теневой обмен', color: 0xa855f7 },
  mag_spirit: { name: 'Духовный хор', color: 0xc4b5fd },
  dem_gate: { name: 'Адские якоря', color: 0xf43f5e },
  dem_necro: { name: 'Костяной каркас', color: 0xd6d3d1 },
  dem_blood: { name: 'Кровавый долг', color: 0xbe123c },
  dem_arch: { name: 'Адская дорога', color: 0xff5722 },
};

const CLASS_SHAPES: Readonly<Record<HeroClassId, EnemyPartShape>> = {
  warrior: 'cone',
  rogue: 'box',
  mage: 'sphere',
  demonologist: 'cylinder',
};

/** Level-30 visual transformation, derived only from current serializable state. */
export function heroAscensionVisualParts(actor: Actor): EnemyPartDef[] | undefined {
  if (!isHeroAscended(actor)) return undefined;
  const kitId = actor.components.heroAbilities?.subclassId;
  const theme = kitId ? ASCENSION_THEMES[kitId] : undefined;
  const classId = actor.components.heroProgression?.heroClass;
  if (!kitId || !theme || !classId) return undefined;
  const shape = CLASS_SHAPES[classId];
  return [
    {
      id: 'ascension_ground_aura', shape: 'cylinder',
      offset: { x: 0, y: 0, z: 0.06 }, size: { x: 1.45, y: 1.45, z: 0.12 }, color: theme.color,
    },
    {
      id: 'ascension_subclass_crest', shape,
      offset: { x: 0, y: 0, z: 1.65 }, size: { x: 0.55, y: 0.55, z: 0.7 }, color: theme.color,
      rotationYDeg: 45,
    },
  ];
}

export function heroAscensionName(kitId: string | undefined): string | undefined {
  return kitId ? ASCENSION_THEMES[kitId]?.name : undefined;
}
