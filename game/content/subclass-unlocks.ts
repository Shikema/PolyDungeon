// Subclass unlock encounters and their persistent counter requirements.
//
// Every one of the 16 subclass kits has exactly one uniquely named boss and three
// uniquely named ordinary mobs. Each mob casts one of that kit's two short abilities
// or ultimate; the boss rotates all three. These are enemy-only combat adaptations:
// player subclass bindings remain metadata-only outside the bounded Mage, Light and Warrior slices.
// A kill of any of the four targets advances the same per-subclass counter. The two-kill threshold,
// 70 HP mobs and 900 HP bosses are deliberately provisional playtest data.

import type { ActorDef } from '../../engine/core/definitions.js';
import type { EnemyPartShape } from '../../engine/core/assembly.js';
import { createEnemyAssembly } from '../../engine/core/assembly.js';
import { FIELD_BOSS } from './field.js';
import { WORLD_BIPED } from './skeletons.js';
import { HERO_KITS } from './hero-kits.js';
import {
  SUBCLASS_ENEMY_ACTIVE_ABILITY_IDS,
  SUBCLASS_ENEMY_ABILITIES,
} from './subclass-enemy-content.js';

export const SUBCLASS_UNLOCK_REQUIRED_KILLS = 2;

interface UnlockContentRow {
  subclassId: string;
  mobNames: readonly [string, string, string];
  bossName: string;
  color: number;
}

const ROWS: readonly UnlockContentRow[] = [
  { subclassId: 'war_berserk', mobNames: ['Берсерк-скелет', 'Рваный наёмник', 'Красная буря'], bossName: 'Красный палач', color: 0xef4444 },
  { subclassId: 'war_guard', mobNames: ['Щитоносец', 'Провокатор стены', 'Последний страж'], bossName: 'Страж последнего рубежа', color: 0x94a3b8 },
  { subclassId: 'war_paladin', mobNames: ['Светоносец', 'Хранитель очищения', 'Судья алтаря'], bossName: 'Судья священного алтаря', color: 0xfde047 },
  { subclassId: 'war_axe', mobNames: ['Топорник', 'Возвращающийся метатель', 'Дождевой топорник'], bossName: 'Метатель топорной бури', color: 0xf97316 },
  { subclassId: 'rog_assassin', mobNames: ['Теневой двойник', 'Дымовой наёмник', 'Теневой разрыв'], bossName: 'Ассасин теней', color: 0x8b5cf6 },
  { subclassId: 'rog_ranger', mobNames: ['Следопыт', 'Ловчий паутины', 'Дальний стрелок'], bossName: 'Хозяин ловушек', color: 0x84cc16 },
  { subclassId: 'rog_tamer', mobNames: ['Зверь стаи', 'Командир зверей', 'Стая зверей'], bossName: 'Вожак стаи', color: 0x22c55e },
  { subclassId: 'rog_archer', mobNames: ['Лучник', 'Многострельный наёмник', 'Перекрёстный лучник'], bossName: 'Перекрёстный стрелок', color: 0x2dd4bf },
  { subclassId: 'mag_elements', mobNames: ['Стихийный страж', 'Ледяной вызыватель', 'Молния четырёх стихий'], bossName: 'Повелитель четырёх стихий', color: 0x67e8f9 },
  { subclassId: 'mag_light', mobNames: ['Световой хорист', 'Целитель света', 'Свет последнего рубежа'], bossName: 'Последний свет', color: 0xfef08a },
  { subclassId: 'mag_dark', mobNames: ['Теневой посланник', 'Поглотитель проклятия', 'Бездна тьмы'], bossName: 'Пакт тьмы', color: 0xa855f7 },
  { subclassId: 'mag_spirit', mobNames: ['Блуждающий дух', 'Духовный копейщик', 'Похоронный призыв'], bossName: 'Похоронный хор', color: 0xc4b5fd },
  { subclassId: 'dem_gate', mobNames: ['Адский пёс', 'Суккуб-привратник', 'Всадник ада'], bossName: 'Привратник ада', color: 0xf43f5e },
  { subclassId: 'dem_necro', mobNames: ['Костяной всадник', 'Поднимающий трупы', 'Вихрь костей'], bossName: 'Некромант костяного каркаса', color: 0xd6d3d1 },
  { subclassId: 'dem_blood', mobNames: ['Кровавый слуга', 'Носитель проклятой крови', 'Кровавый обряд'], bossName: 'Кровавый барон', color: 0xbe123c },
  { subclassId: 'dem_arch', mobNames: ['Архидемон', 'Когти демона', 'Адский вихрь'], bossName: 'Всадник хаоса', color: 0xff5722 },
] as const;

export interface SubclassUnlockEnemy {
  defId: string;
  name: string;
  kind: 'enemy' | 'elite' | 'boss';
  /** Enemy-only ability IDs; ordinary mobs have one, elites/bosses have their kit abilities. */
  abilityIds: readonly string[];
}

export interface SubclassUnlockRequirement {
  subclassId: string;
  mobs: readonly [SubclassUnlockEnemy, SubclassUnlockEnemy, SubclassUnlockEnemy];
  boss: SubclassUnlockEnemy;
  /** Backwards-compatible aliases for the first mob and the boss. */
  mobDefId: string;
  mobName: string;
  bossDefId: string;
  bossName: string;
  mobDefIds: readonly string[];
  mobNames: readonly string[];
  /** Total qualifying mob + named-boss kills needed for this subclass. */
  requiredKills: number;
  /** Shared presentation colour for the unlock encounter and menu. */
  color: number;
}

export const SUBCLASS_UNLOCK_REQUIREMENTS: readonly SubclassUnlockRequirement[] = ROWS.map((row) => {
  const active = SUBCLASS_ENEMY_ACTIVE_ABILITY_IDS[row.subclassId];
  if (!active) throw new Error(`missing enemy ability mapping for '${row.subclassId}'`);
  const mobs = row.mobNames.map((name, index) => ({
    defId: index === 0 ? `unlock_${row.subclassId}_mob` : `unlock_${row.subclassId}_mob_${index + 1}`,
    name,
    kind: index === 2 ? 'elite' as const : 'enemy' as const,
    abilityIds: [active[index]],
  })) as unknown as SubclassUnlockRequirement['mobs'];
  const boss: SubclassUnlockEnemy = {
    defId: `unlock_${row.subclassId}_boss`,
    name: row.bossName,
    kind: 'boss',
    abilityIds: [...active],
  };
  return {
    subclassId: row.subclassId,
    mobs,
    boss,
    mobDefId: mobs[0].defId,
    mobName: mobs[0].name,
    bossDefId: boss.defId,
    bossName: boss.name,
    mobDefIds: mobs.map((mob) => mob.defId),
    mobNames: mobs.map((mob) => mob.name),
    requiredKills: SUBCLASS_UNLOCK_REQUIRED_KILLS,
    color: row.color,
  };
});

const SHAPES: readonly EnemyPartShape[] = ['box', 'sphere', 'cylinder', 'cone'];

function unlockAssembly(id: string, color: number, index: number, boss: boolean) {
  const shape = SHAPES[index % SHAPES.length];
  const scale = boss ? 1.35 : 1;
  return createEnemyAssembly({
    id: `${id}_assembly`,
    parts: [
      {
        id: 'core', shape,
        offset: { x: 0, y: 0, z: boss ? 0.9 : 0.55 },
        size: { x: 1.05 * scale, y: 0.9 * scale, z: 1.1 * scale },
        color,
      },
      {
        id: 'eye', shape: 'sphere',
        offset: { x: 0, y: -0.42 * scale, z: boss ? 1.35 : 0.9 },
        size: { x: 0.28 * scale, y: 0.16 * scale, z: 0.22 * scale },
        color: 0xf8fafc,
      },
      ...(boss ? [{
        id: 'crest', shape: 'cone' as const,
        offset: { x: 0, y: 0.08, z: 1.85 },
        size: { x: 0.42, y: 0.5, z: 0.65 },
        color,
        rotationYDeg: 45,
      }] : []),
    ],
  });
}

export const SUBCLASS_UNLOCK_MOB_ACTOR_DEFS: readonly ActorDef[] = SUBCLASS_UNLOCK_REQUIREMENTS.flatMap((requirement, requirementIndex) =>
  requirement.mobs.map((mob, mobIndex) => ({
    ...WORLD_BIPED,
    id: mob.defId,
    name: mob.name,
    kind: mob.kind,
    maxHp: mob.kind === 'elite' ? 105 : 70,
    radius: mob.kind === 'elite' ? 0.85 : 0.7,
    speed: 2.4,
    abilityIds: [...mob.abilityIds],
    ai: { profile: 'abilities' as const },
    enemyKit: { subclassId: requirement.subclassId },
    assembly: unlockAssembly(mob.defId, requirement.color, requirementIndex * 3 + mobIndex, false),
  })),
);

export const SUBCLASS_UNLOCK_BOSS_ACTOR_DEFS: readonly ActorDef[] = SUBCLASS_UNLOCK_REQUIREMENTS.map((requirement, index) => ({
  ...FIELD_BOSS,
  id: requirement.boss.defId,
  name: requirement.boss.name,
  maxHp: 900,
  radius: 1.25,
  speed: 2.2,
  phase: 'phase_1',
  abilityIds: [...requirement.boss.abilityIds],
  ai: { profile: 'abilities' as const, patternPool: 'boss' as const, patternCount: 4 },
  enemyKit: {
    subclassId: requirement.subclassId,
    bossSummons: {
      hpStepFraction: 0.2,
      count: 2,
      mobDefIds: [...requirement.mobDefIds],
    },
  },
  assembly: unlockAssembly(requirement.boss.defId, requirement.color, index, true),
}));

export const SUBCLASS_UNLOCK_ACTOR_DEFS: readonly ActorDef[] = [
  ...SUBCLASS_UNLOCK_MOB_ACTOR_DEFS,
  ...SUBCLASS_UNLOCK_BOSS_ACTOR_DEFS,
];

const BY_ACTOR_ID = new Map<string, SubclassUnlockRequirement>();
for (const requirement of SUBCLASS_UNLOCK_REQUIREMENTS) {
  for (const mob of requirement.mobs) BY_ACTOR_ID.set(mob.defId, requirement);
  BY_ACTOR_ID.set(requirement.boss.defId, requirement);
}

export function subclassUnlockForActorDef(defId: string): SubclassUnlockRequirement | undefined {
  return BY_ACTOR_ID.get(defId);
}

export function subclassUnlockForKit(kitId: string): SubclassUnlockRequirement | undefined {
  return SUBCLASS_UNLOCK_REQUIREMENTS.find((requirement) => requirement.subclassId === kitId);
}

/** Validate the content contract before it is registered into a live definition set. */
export function validateSubclassUnlockContent(): string[] {
  const errors: string[] = [];
  const knownKits = new Set(HERO_KITS.map((kit) => kit.id));
  const kits = new Set<string>();
  const actorIds = new Set<string>();
  const enemyNames = new Set<string>();
  const abilityIds = new Set(SUBCLASS_ENEMY_ABILITIES.map((ability) => ability.id));

  for (const kit of HERO_KITS) {
    if (!SUBCLASS_UNLOCK_REQUIREMENTS.some((requirement) => requirement.subclassId === kit.id)) {
      errors.push(`missing unlock encounter for subclass '${kit.id}'`);
    }
  }
  if (SUBCLASS_UNLOCK_REQUIREMENTS.length !== HERO_KITS.length) {
    errors.push(`expected ${HERO_KITS.length} unlock requirements, got ${SUBCLASS_UNLOCK_REQUIREMENTS.length}`);
  }

  for (const requirement of SUBCLASS_UNLOCK_REQUIREMENTS) {
    if (kits.has(requirement.subclassId)) errors.push(`duplicate subclass '${requirement.subclassId}'`);
    if (!knownKits.has(requirement.subclassId)) errors.push(`unknown subclass '${requirement.subclassId}'`);
    kits.add(requirement.subclassId);
    if (!Number.isSafeInteger(requirement.requiredKills) || requirement.requiredKills <= 0) {
      errors.push(`invalid kill requirement for '${requirement.subclassId}'`);
    }
    if (requirement.mobs.length !== 3) errors.push(`subclass '${requirement.subclassId}' must have exactly three mobs`);
    const expected = SUBCLASS_ENEMY_ACTIVE_ABILITY_IDS[requirement.subclassId];
    if (!expected) {
      errors.push(`missing active ability mapping for '${requirement.subclassId}'`);
      continue;
    }
    requirement.mobs.forEach((mob, index) => {
      if (mob.abilityIds.length !== 1 || mob.abilityIds[0] !== expected[index]) {
        errors.push(`mob '${mob.defId}' must use active ability '${expected[index]}'`);
      }
      if (!abilityIds.has(mob.abilityIds[0])) errors.push(`mob '${mob.defId}' references missing enemy ability '${mob.abilityIds[0]}'`);
    });
    if (requirement.boss.abilityIds.length !== 3 || requirement.boss.abilityIds.some((id, index) => id !== expected[index])) {
      errors.push(`boss '${requirement.boss.defId}' must rotate all three active abilities`);
    }
    for (const id of requirement.boss.abilityIds) {
      if (!abilityIds.has(id)) errors.push(`boss '${requirement.boss.defId}' references missing enemy ability '${id}'`);
    }
    if (requirement.mobDefId !== requirement.mobs[0]?.defId || requirement.mobName !== requirement.mobs[0]?.name) {
      errors.push(`first-mob aliases are inconsistent for '${requirement.subclassId}'`);
    }
    if (requirement.bossDefId !== requirement.boss.defId || requirement.bossName !== requirement.boss.name) {
      errors.push(`boss aliases are inconsistent for '${requirement.subclassId}'`);
    }
    for (const enemy of [...requirement.mobs, requirement.boss]) {
      if (actorIds.has(enemy.defId)) errors.push(`duplicate unlock actor '${enemy.defId}'`);
      actorIds.add(enemy.defId);
      if (typeof enemy.name !== 'string' || !enemy.name.trim()) errors.push(`unlock enemy '${enemy.defId}' has no name`);
      if (enemyNames.has(enemy.name)) errors.push(`duplicate unlock enemy name '${enemy.name}'`);
      enemyNames.add(enemy.name);
      const matching = SUBCLASS_UNLOCK_ACTOR_DEFS.filter((actor) => actor.id === enemy.defId);
      if (matching.length !== 1) errors.push(`expected one unlock actor definition '${enemy.defId}'`);
      else {
        if (matching[0].name !== enemy.name) errors.push(`unlock actor '${enemy.defId}' has the wrong display name`);
        if (matching[0].ai?.profile !== 'abilities' || matching[0].ai.patternIds !== undefined) {
          errors.push(`unlock actor '${enemy.defId}' must use the abilities AI profile`);
        }
        if (JSON.stringify(matching[0].abilityIds) !== JSON.stringify(enemy.abilityIds)) {
          errors.push(`unlock actor '${enemy.defId}' has the wrong ability allow-list`);
        }
      }
    }
  }

  const registeredIds = new Set<string>();
  for (const actor of SUBCLASS_UNLOCK_ACTOR_DEFS) {
    if (registeredIds.has(actor.id)) errors.push(`duplicate unlock actor definition '${actor.id}'`);
    registeredIds.add(actor.id);
    if (!actorIds.has(actor.id)) errors.push(`unregistered unlock actor '${actor.id}'`);
    if (!actor.name?.trim()) errors.push(`unlock actor '${actor.id}' has no display name`);
  }
  for (const id of actorIds) {
    if (!registeredIds.has(id)) errors.push(`missing unlock actor definition '${id}'`);
  }
  if (SUBCLASS_UNLOCK_ACTOR_DEFS.length !== SUBCLASS_UNLOCK_REQUIREMENTS.length * 4) {
    errors.push(`expected four unlock actors per subclass`);
  }
  return errors;
}
