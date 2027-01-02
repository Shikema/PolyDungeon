// Subclass kit roster for the hero_abilities core.
// There are intentionally no damage amounts or cooldown numbers on the bindings here.
// `combat: false` keeps unimplemented subclass abilities out of the combat pipeline.
// The bounded Mage (Four Elements and Light) and Warrior vertical slices are the explicit
// exceptions: their active bindings use the separate hero-combat registry. The four
// broad-class basic attacks are separate live AbilityDefs and are not included in the
// 64-subclass-ability count.
//
// APPROVED USER ROSTER (2026-12-30): all 64 subclass bindings below are approved design
// and require implementation. Do not rename, remove, replace or redesign their authored
// fields. Only combat flags may change as real implementations land; numeric balance
// remains provisional. See AGENTS.md and PolyDungeon_CLASS_SKILLSETS_APPROVED.md.

import type { ActorDef } from '../../engine/core/definitions.js';
import type {
  HeroAbilityDefinition,
  HeroAbilitySlot,
  HeroAbilityTargetMode,
  HeroAbilityTrigger,
  HeroClassId,
  HeroKitDefinition,
} from '../../engine/core/hero_abilities.js';

interface AbilityDraft {
  id: string;
  name: string;
  slot: HeroAbilitySlot;
  mechanic: string;
  trigger: HeroAbilityTrigger;
  details?: Record<string, unknown>;
  targeting: HeroAbilityTargetMode;
  priority: number;
}

const kitList: HeroKitDefinition[] = [];
const abilityList: HeroAbilityDefinition[] = [];

// The bounded Mage (Four Elements and Light) and Warrior vertical slices have live
// combat definitions. Warrior passives are separate data-only rules with non-activatable
// bindings; Light resonance remains metadata-only. Only listed active casts are scheduler entries.
const LIVE_SUBCLASS_ABILITY_IDS = new Set([
  'mag_elements_bolt',
  'mag_elements_nova',
  'mag_elements_convergence',
  'mag_light_ray',
  'mag_light_heal',
  'mag_light_last_light',
  'war_berserk_rend',
  'war_berserk_ground_pound',
  'war_berserk_red_storm',
  'war_guard_shield_bash',
  'war_guard_taunt',
  'war_guard_last_stand',
  'war_paladin_light_strike',
  'war_paladin_cleanse',
  'war_paladin_judgment',
  'war_axe_return',
  'war_axe_spin',
  'war_axe_rain',
]);

function d(
  id: string,
  name: string,
  slot: HeroAbilitySlot,
  mechanic: string,
  trigger: HeroAbilityTrigger = { when: 'targetInRange' },
  details?: Record<string, unknown>,
  targeting?: HeroAbilityTargetMode,
  priority?: number,
): AbilityDraft {
  return {
    id,
    name,
    slot,
    mechanic,
    trigger,
    ...(details ? { details } : {}),
    targeting: targeting ?? (slot === 'passive' ? 'self' : 'nearestEnemy'),
    priority: priority ?? (slot === 'ultimate' ? 30 : slot === 'short' ? 10 : 0),
  };
}

function defineKit(
  id: string,
  hero: HeroClassId,
  name: string,
  passive: AbilityDraft,
  short: readonly [AbilityDraft, AbilityDraft],
  ultimate: AbilityDraft,
): void {
  const bind = (draft: AbilityDraft): HeroAbilityDefinition => ({
    heroId: hero,
    heroClass: hero,
    kitId: id,
    abilityId: draft.id,
    name: draft.name,
    slot: draft.slot,
    mechanic: draft.mechanic,
    trigger: draft.trigger,
    targeting: draft.targeting,
    priority: draft.priority,
    combat: LIVE_SUBCLASS_ABILITY_IDS.has(draft.id),
    ...(draft.details ? { details: draft.details } : {}),
  });
  const bindings = [passive, ...short, ultimate].map(bind);
  kitList.push({
    id,
    hero,
    name,
    passiveId: passive.id,
    shortIds: [short[0].id, short[1].id],
    ultimateId: ultimate.id,
  });
  abilityList.push(...bindings);
}

function base(
  hero: HeroClassId,
  id: string,
  name: string,
  mechanic: string,
  details?: Record<string, unknown>,
): HeroAbilityDefinition {
  return {
    heroId: hero,
    heroClass: hero,
    abilityId: id,
    name,
    slot: 'basic',
    mechanic,
    trigger: { when: 'targetInRange' },
    targeting: 'nearestEnemy',
    priority: 0,
    combat: true,
    ...(details ? { details } : {}),
  };
}

const always: HeroAbilityTrigger = { when: 'always' };
const inRange: HeroAbilityTrigger = { when: 'targetInRange' };
const group = (count: number, radius?: number): HeroAbilityTrigger => ({
  when: 'enemyCountAtLeast', count, ...(radius !== undefined ? { radius } : {}),
});
const hpBelow = (threshold: number): HeroAbilityTrigger => ({ when: 'hpBelow', threshold });
const hpAbove = (threshold: number): HeroAbilityTrigger => ({ when: 'hpAbove', threshold });
const targetHpBelow = (threshold: number): HeroAbilityTrigger => ({ when: 'targetHpBelow', threshold });
const status = (statusId: string, target: 'self' | 'enemy' = 'enemy'): HeroAbilityTrigger => ({
  when: 'statusActive', statusId, target,
});
const noSummon: HeroAbilityTrigger = { when: 'summonCount', count: 0, comparison: 'equal' };
const hasSummon: HeroAbilityTrigger = { when: 'summonCount', count: 1, comparison: 'atLeast' };

// ---------------------------------------------------------------------------
// Воин — first in the implementation sequence
// ---------------------------------------------------------------------------

defineKit('war_berserk', 'warrior', 'Берсерк',
  d('war_berserk_fury', 'Кровавая ярость', 'passive', 'low_hp_outgoing_damage', always, { lifesteal: false }),
  [
    d('war_berserk_rend', 'Рваный удар', 'short', 'melee_bleed', inRange, { statusId: 'war_bleeding' }),
    d('war_berserk_ground_pound', 'Удар о землю', 'short', 'caster_area_knockback', group(2, 4), { forcedMovement: 'knockback' }, 'self'),
  ],
  d('war_berserk_red_storm', 'Красная буря', 'ultimate', 'bounded_area_pulses_bleed', {
    anyOf: [group(2, 5), hpBelow(0.25)],
  }, { pulses: 'bounded', lifesteal: false, teleport: false }, 'self'),
);

defineKit('war_guard', 'warrior', 'Страж',
  d('war_guard_stance', 'Неподвижная стена', 'passive', 'stationary_damage_reduction', { when: 'notMoving' }, { immunity: false }),
  [
    d('war_guard_shield_bash', 'Щитовой удар', 'short', 'melee_stun_self_shield', inRange, { bossStun: false, selfShield: true }),
    d('war_guard_taunt', 'Провокация', 'short', 'enemy_casting_taunt_damage_reduction', { when: 'enemyCasting', radius: 6 }, { movement: false }),
  ],
  d('war_guard_last_stand', 'Последний рубеж', 'ultimate', 'defensive_zone_push_shield_cleanse', hpBelow(0.25), {
    invulnerability: false, untargetable: false, cleanseMovementBlock: true,
  }, 'self'),
);

defineKit('war_paladin', 'warrior', 'Палладин',
  d('war_paladin_blessing', 'Благословенный огонь', 'passive', 'third_hit_holy_proc', always, { procEvery: 3 }),
  [
    d('war_paladin_light_strike', 'Световой удар', 'short', 'melee_holy_blessed', inRange, { statusId: 'war_blessed', target: 'self' }),
    d('war_paladin_cleanse', 'Очищение', 'short', 'cleanse_bounded_heal', { when: 'heroDebuffActive' }, { healingCap: 'per-encounter' }, 'self'),
  ],
  d('war_paladin_judgment', 'Суд Божий', 'ultimate', 'holy_area_cursed', {
    anyOf: [group(2), targetHpBelow(0.25)],
  }, { execute: false, playerImmunity: false }, 'point'),
);

defineKit('war_axe', 'warrior', 'Метатель топоров',
  d('war_axe_marksman', 'Меткая рука', 'passive', 'distance_projectile_damage', always, { lifesteal: false }),
  [
    d('war_axe_return', 'Возвращающийся топор', 'short', 'returning_piercing_axe', inRange, { aimingInput: false }),
    d('war_axe_spin', 'Топорный разворот', 'short', 'melee_spin_knockback', group(2, 4), { projectileFan: false }, 'self'),
  ],
  d('war_axe_rain', 'Дождь топоров', 'ultimate', 'area_axe_rain_knockback', group(2, 5), { areaLifesteal: false }, 'point'),
);

// ---------------------------------------------------------------------------
// Вор — second in the implementation sequence
// ---------------------------------------------------------------------------

defineKit('rog_assassin', 'rogue', 'Ассасин',
  d('rog_assassin_shadow', 'Тень', 'passive', 'dodge_next_hit_bonus', { when: 'dodgeActive' }, { teleport: false }),
  [
    d('rog_assassin_shadow_strike', 'Теневой удар', 'short', 'melee_mark_isolated_bonus', inRange, {
      statusId: 'rog_hunted', teleport: false, forcedMovement: false,
    }),
    d('rog_assassin_smoke_bomb', 'Дымовая шашка', 'short', 'bounded_untargetable_smoke', {
      anyOf: [group(1), { when: 'heroTargeted' }],
    }, { untargetable: true, teleport: false, forcedMovement: false, stacking: false }, 'self'),
  ],
  d('rog_assassin_shadow_burst', 'Теневой разрыв', 'ultimate', 'marked_area_detonation_vulnerability', {
    when: 'statusCountAtLeast', statusId: 'rog_hunted', count: 2,
  }, { targetCap: 'fixed', teleport: false, execute: false, lifesteal: false }, 'point'),
);

defineKit('rog_ranger', 'rogue', 'Рейнджер',
  d('rog_ranger_tracker', 'Следопыт', 'passive', 'marked_target_priority_trap_duration', always, { damageBonus: false }),
  [
    d('rog_ranger_snare', 'Обездвиживающая ловушка', 'short', 'trap_root_mark', inRange, {
      statusId: 'rog_hunted', root: true,
    }, 'point'),
    d('rog_ranger_web', 'Ловчая сеть', 'short', 'net_root_armor_reduction', inRange, {
      root: true, armorReduction: 0.1, armorDurationMatchesRoot: true,
    }, 'point'),
  ],
  d('rog_ranger_long_shot', 'Дальний выстрел', 'ultimate', 'piercing_shot_root', {
    anyOf: [status('rog_hunted'), targetHpBelow(0.25)],
  }, { execute: false, lifesteal: false }),
);

defineKit('rog_tamer', 'rogue', 'Укротитель',
  d('rog_tamer_bond', 'Узы зверя', 'passive', 'beast_damage_speed_aura', hasSummon, { playerHealing: false }),
  [
    d('rog_tamer_call', 'Призыв зверя', 'short', 'summon_bounded_beast', { allOf: [noSummon, inRange] }, { playerInput: false }),
    d('rog_tamer_command', 'Команда', 'short', 'beast_area_attack_knockback', { allOf: [hasSummon, inRange] }, { playerInput: false }),
  ],
  d('rog_tamer_pack', 'Стая', 'ultimate', 'summon_pack_haste', {
    anyOf: [group(2), hpBelow(0.25)],
  }, { summonCap: 'explicit', playerHealing: false, teleport: false, immunity: false }, 'self'),
);

defineKit('rog_archer', 'rogue', 'Лучник',
  d('rog_archer_precision', 'Точность', 'passive', 'long_range_projectile_damage', always, { lifesteal: false }),
  [
    d('rog_archer_pierce', 'Проникающая стрела', 'short', 'aligned_piercing_arrow', {
      when: 'aligned', count: 2,
    }, { aimingInput: false }),
    d('rog_archer_multishot', 'Мультишот', 'short', 'fixed_target_volley', group(2), { lifesteal: false }),
  ],
  d('rog_archer_crossfire', 'Перекрёстный огонь', 'ultimate', 'deterministic_crossfire_single_hit', group(3), {
    targetCap: 'fixed', teleport: false, lifesteal: false,
  }),
);

// ---------------------------------------------------------------------------
// Маг — remaining heroes, followed by Демонолог
// ---------------------------------------------------------------------------

defineKit('mag_elements', 'mage', 'Четыре стихии',
  d('mag_elements_rotation', 'Ротация стихий', 'passive', 'deterministic_element_rotation', always, {
    order: ['fire', 'ice', 'lightning', 'void'], usesWorldRng: false,
  }),
  [
    d('mag_elements_bolt', 'Стихийный снаряд', 'short', 'elemental_projectile', inRange, {
      elementRotation: true,
    }, 'nearestEnemy', 10),
    d('mag_elements_nova', 'Стихийная нова', 'short', 'elemental_area_nova', group(2), {
      elementRotation: true,
    }, 'point', 11),
  ],
  d('mag_elements_convergence', 'Схождение стихий', 'ultimate', 'four_elemental_waves', {
    anyOf: [group(2), hpBelow(0.25)],
  }, {
    order: ['fire', 'ice', 'lightning', 'void'], teleport: false, lifesteal: false,
  }, 'point', 30),
);

defineKit('mag_light', 'mage', 'Света',
  d('mag_light_resonance', 'Световой резонанс', 'passive', 'cleanse_holy_echo_blessed', { when: 'heroDebuffActive' }, {
    shield: false, healing: false, immunity: false,
  }),
  [
    d('mag_light_ray', 'Луч света', 'short', 'holy_beam_blessed', inRange, { statusId: 'blessed' }),
    d('mag_light_heal', 'Исцеление', 'short', 'cleanse_bounded_heal', {
      anyOf: [hpBelow(0.5), { when: 'heroDebuffActive' }],
    }, { healingCap: 'per-encounter', lifesteal: false }, 'self'),
  ],
  d('mag_light_last_light', 'Последний свет', 'ultimate', 'cleanse_heal_shield_once', hpBelow(0.25), {
    fullHeal: false, invulnerability: false, untargetable: false, oncePerEncounter: true,
  }, 'self'),
);

defineKit('mag_dark', 'mage', 'Тьмы',
  d('mag_dark_pact', 'Теневой пакт', 'passive', 'cursed_damage_amp_bounded_detonation', always, {
    heroSelfDamage: false, curseCap: 'explicit',
  }),
  [
    d('mag_dark_bolt', 'Теневой снаряд', 'short', 'void_projectile_cursed', inRange, { statusId: 'cursed' }),
    d('mag_dark_consume', 'Поглощение проклятия', 'short', 'consume_curse_reduce_outgoing', status('cursed'), {
      healing: false,
    }),
  ],
  d('mag_dark_abyss', 'Бездна', 'ultimate', 'curse_detonation_sequence', {
    when: 'statusCountAtLeast', statusId: 'cursed', count: 3,
  }, { healing: false, teleport: false }, 'point'),
);

defineKit('mag_spirit', 'mage', 'Повелитель духов',
  d('mag_spirit_aura', 'Духовная аура', 'passive', 'spirit_damage_speed_aura', hasSummon, {
    summonCap: 'explicit', playerHealing: false,
  }),
  [
    d('mag_spirit_call', 'Призыв духа', 'short', 'summon_one_spirit', { allOf: [noSummon, inRange] }, { playerInput: false }),
    d('mag_spirit_lance', 'Духовное копьё', 'short', 'spirit_piercing_line', { allOf: [hasSummon, inRange] }, {
      aimingInput: false, lifesteal: false,
    }),
  ],
  d('mag_spirit_funeral', 'Похороны душ', 'ultimate', 'raise_bounded_spirits_from_dead', { when: 'deadNearby' }, {
    summonCap: 'explicit', playerHealing: false, teleport: false, immunity: false,
  }, 'point'),
);

// ---------------------------------------------------------------------------
// Демонолог — final hero in this core pass
// ---------------------------------------------------------------------------

defineKit('dem_gate', 'demonologist', 'Привратник ада',
  d('dem_gate_soul_reaper', 'Душегуб', 'passive', 'soul_charges_bounded', group(1), {
    healing: false, chargeCap: 'explicit',
  }),
  [
    d('dem_gate_cerberus', 'Цербер', 'short', 'summon_cerberus_melee', { allOf: [noSummon, inRange] }, {
      summonCap: 1, lifetime: 'explicit',
    }),
    d('dem_gate_succubus', 'Суккуб', 'short', 'summon_succubus_ranged_cursed', { allOf: [noSummon, inRange] }, {
      summonCap: 1, statusId: 'cursed', healing: false,
    }),
  ],
  d('dem_gate_chaos_rider', 'Всадник Хаоса', 'ultimate', 'summon_chaos_rider_area_fire_trail', {
    anyOf: [group(2), hpBelow(0.25)],
  }, { summonCap: 'explicit', playerTeleport: false, rewards: false, immunity: false }, 'point'),
);

defineKit('dem_necro', 'demonologist', 'Некромант',
  d('dem_necro_curse_aura', 'Аура порчи', 'passive', 'summon_damage_reduction_aura', group(1), {
    damageReduction: 0.1, healing: false,
  }),
  [
    d('dem_necro_bone', 'Костяной снаряд', 'short', 'bone_projectile_cursed', inRange, {
      statusId: 'cursed', lifesteal: false,
    }),
    d('dem_necro_raise', 'Поднять труп', 'short', 'raise_abilityless_corpse', { when: 'deadNearby' }, {
      abilities: 'basic-physical-melee-only', summonCap: 'explicit', lifetime: 'explicit',
    }, 'point'),
  ],
  d('dem_necro_bone_vortex', 'Вихрь костей', 'ultimate', 'summon_centred_bone_vortex', hasSummon, {
    summonCap: 'explicit', playerHealing: false, teleport: false, immunity: false,
  }, 'point'),
);

defineKit('dem_blood', 'demonologist', 'Кровавый барон',
  d('dem_blood_thirst', 'Жажда крови', 'passive', 'low_target_hp_damage', always, {
    heroLowHpAttackSpeed: false, healing: false, caps: 'explicit',
  }),
  [
    d('dem_blood_corpse_burst', 'Взрыв трупов', 'short', 'corpse_area_damage', { when: 'deadNearby' }, {
      healing: false,
    }, 'point'),
    d('dem_blood_cursed_blood', 'Проклятая кровь', 'short', 'retaliation_cursed_blood_damage_reduction', group(1), {
      statusId: 'cursed_blood', healing: false, cap: 'explicit',
    }),
  ],
  d('dem_blood_sacrifice', 'Кровавый обряд', 'ultimate', 'hp_cost_cursed_blood_splash', {
    allOf: [hpAbove(0.5), group(1)],
  }, {
    hpCostFraction: 0.25, minimumHeroHpFraction: 0.5, autoCastAtOrBelowMinimum: false,
    statusId: 'cursed_blood',
  }, 'self'),
);

defineKit('dem_arch', 'demonologist', 'Архидемон',
  d('dem_arch_hell_step', 'Адская поступь', 'passive', 'bounded_fire_trail', always, {
    segmentCap: 'explicit', lowHpExplosion: false,
  }),
  [
    d('dem_arch_devil_claws', 'Когти дьявола', 'short', 'melee_armor_pierce', inRange, {
      armorPierce: 0.25, additionalStatus: false,
    }),
    d('dem_arch_fire_breath', 'Огненное дыхание', 'short', 'cone_fire_burning_trail', inRange, {
      statusId: 'burning', directionalInput: false,
    }),
  ],
  d('dem_arch_hellstorm', 'Адский вихрь', 'ultimate', 'seeded_demon_fire_trails', {
    anyOf: [group(2), hpBelow(0.25)],
  }, {
    demonCap: 'explicit', trailCap: 'explicit', playerImmunity: false,
    teleport: false, hellishStepRadiusIncrease: false,
  }, 'self'),
);

export const HERO_KITS: readonly HeroKitDefinition[] = kitList;
export const HERO_ABILITY_DEFINITIONS: readonly HeroAbilityDefinition[] = abilityList;

export const HERO_BASE_ABILITIES: readonly HeroAbilityDefinition[] = [
  base('warrior', 'war_basic_cleave', 'Широкий мечевой замах', 'front_arc_knockback', { lifesteal: false }),
  base('rogue', 'rog_basic_dual_slash', 'Двойной укол', 'two_quick_single_target_hits', {
    projectile: false, lifesteal: false,
  }),
  base('mage', 'mag_basic_arcane_bolt', 'Арканный снаряд', 'single_arcane_projectile', {
    elementalStatus: false, lifesteal: false,
  }),
  base('demonologist', 'dem_basic_demon_claw', 'Демонический коготь', 'cursed_melee_single_target', {
    projectile: false, statusApplication: false, lifesteal: false,
  }),
];

/** All bindings, including the four separate base attacks. */
export const HERO_ALL_ABILITY_DEFINITIONS: readonly HeroAbilityDefinition[] = [
  ...HERO_BASE_ABILITIES,
  ...HERO_ABILITY_DEFINITIONS,
];

/** Optional actor definitions for tests/future scene selection; no class-selection UI. */
export const HERO_ACTOR_DEFS: readonly ActorDef[] = [
  {
    id: 'warrior_hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 6,
    hero: { heroClass: 'warrior' },
  },
  {
    id: 'rogue_hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 6,
    hero: { heroClass: 'rogue' },
  },
  {
    id: 'mage_hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 6,
    hero: { heroClass: 'mage' },
  },
  {
    id: 'demonologist_hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 6,
    hero: { heroClass: 'demonologist' },
  },
];
