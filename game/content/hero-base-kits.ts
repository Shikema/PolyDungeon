// Approved base-class 1+2+1 kits, separate from the frozen subclass roster.
// Numeric values are provisional playtest balance. All non-passive abilities are
// automatic; event-driven reactions are executed by engine/sim/base-kits.ts.

import type { AbilityDef, StatusDef } from '../../engine/core/definitions.js';
export { HERO_BASE_KIT_BALANCE } from '../../engine/core/base-kit-balance.js';
import type {
  HeroAbilityDefinition,
  HeroBaseKitDefinition,
  HeroClassId,
  HeroAbilitySlot,
  HeroAbilityTargetMode,
  HeroAbilityTrigger,
} from '../../engine/core/hero_abilities.js';

export const HERO_BASE_KITS: readonly HeroBaseKitDefinition[] = [
  { id: 'war_base', hero: 'warrior', name: 'Воин · базовый класс', passiveId: 'war_base_motion', shortIds: ['war_base_turn', 'war_base_reach'], ultimateId: 'war_base_iron_front' },
  { id: 'rog_base', hero: 'rogue', name: 'Вор · базовый класс', passiveId: 'rog_base_combo', shortIds: ['rog_base_interrupt', 'rog_base_killchain'], ultimateId: 'rog_base_flurry' },
  { id: 'mag_base', hero: 'mage', name: 'Маг · базовый класс', passiveId: 'mag_base_charge', shortIds: ['mag_base_barrier', 'mag_base_reserve'], ultimateId: 'mag_base_timelock' },
  { id: 'dem_base', hero: 'demonologist', name: 'Демонолог · базовый класс', passiveId: 'dem_base_dread', shortIds: ['dem_base_roar', 'dem_base_counter'], ultimateId: 'dem_base_chaos' },
];

interface Draft {
  id: string;
  name: string;
  slot: HeroAbilitySlot;
  mechanic: string;
  trigger: HeroAbilityTrigger;
  targeting?: HeroAbilityTargetMode;
  priority?: number;
  details?: Record<string, unknown>;
}

const always: HeroAbilityTrigger = { when: 'always' };
const inRange: HeroAbilityTrigger = { when: 'targetInRange' };
const group = (count: number, radius: number): HeroAbilityTrigger => ({ when: 'enemyCountAtLeast', count, radius });
const casting = (radius: number): HeroAbilityTrigger => ({ when: 'enemyCasting', radius });

const drafts: readonly Draft[] = [
  // Warrior
  { id: 'war_base_motion', name: 'Ритм движения', slot: 'passive', mechanic: 'moving_basic_cooldown', trigger: { when: 'moving' }, details: { damageReduction: false, lowHpBonus: false, lifesteal: false } },
  { id: 'war_base_turn', name: 'Разворот', slot: 'short', mechanic: 'behind_melee_cleave', trigger: inRange, targeting: 'nearestEnemy', details: { teleport: false, stun: false, forcedMovement: false } },
  { id: 'war_base_reach', name: 'Дальний замах', slot: 'short', mechanic: 'next_basic_range', trigger: inRange, targeting: 'self', details: { projectile: false, pierce: false, hits: 1 } },
  { id: 'war_base_iron_front', name: 'Железный фронт', slot: 'ultimate', mechanic: 'timed_front_arc_bonus', trigger: group(2, 4), targeting: 'self', details: { immunity: false, teleport: false, extraPulseSequence: false } },
  // Rogue
  { id: 'rog_base_combo', name: 'Комбо', slot: 'passive', mechanic: 'single_target_hit_combo', trigger: always, details: { marks: false, teleport: false, lifesteal: false } },
  { id: 'rog_base_interrupt', name: 'Финт', slot: 'short', mechanic: 'cast_interrupt_dagger', trigger: casting(2.2), targeting: 'nearestEnemy', details: { root: false, stun: false, smoke: false, untargetable: false } },
  { id: 'rog_base_killchain', name: 'Продолжение комбо', slot: 'short', mechanic: 'kill_dual_slash_chain', trigger: { when: 'deadNearby' }, targeting: 'nearestEnemy', details: { corpseEffects: false, lifesteal: false } },
  { id: 'rog_base_flurry', name: 'Финальный ритм', slot: 'ultimate', mechanic: 'timed_same_target_extra_hit', trigger: inRange, targeting: 'self', details: { execute: false, invisibility: false, teleport: false, multiTargetProjectiles: false } },
  // Mage
  { id: 'mag_base_charge', name: 'Арканный заряд', slot: 'passive', mechanic: 'basic_bolt_charge_cap', trigger: always, details: { elementalRotation: false, curses: false, lifesteal: false } },
  { id: 'mag_base_barrier', name: 'Арканный барьер', slot: 'short', mechanic: 'incoming_projectile_interception', trigger: { when: 'heroTargeted' }, targeting: 'self', details: { shield: false, invulnerability: false, damage: false } },
  { id: 'mag_base_reserve', name: 'Арканный резерв', slot: 'short', mechanic: 'damage_preserves_charge_and_recharge', trigger: { when: 'heroDebuffActive' }, targeting: 'self', details: { healing: false, damageReduction: false } },
  { id: 'mag_base_timelock', name: 'Арканная пауза', slot: 'ultimate', mechanic: 'cluster_cast_cooldown_pause', trigger: group(2, 4), targeting: 'self', details: { damage: false, stun: false, root: false, teleport: false, summon: false } },
  // Demonologist
  { id: 'dem_base_dread', name: 'Демонический нажим', slot: 'passive', mechanic: 'casting_enemy_basic_cooldown', trigger: casting(4), details: { lowHpBonus: false, healing: false, bloodBaronStacking: false } },
  { id: 'dem_base_roar', name: 'Демонический рёв', slot: 'short', mechanic: 'group_interrupt_and_fear', trigger: group(2, 4), targeting: 'self', details: { fearPreventsCasts: true, stun: false, root: false, damage: false } },
  { id: 'dem_base_counter', name: 'Когти тьмы', slot: 'short', mechanic: 'miss_counter_and_fear', trigger: { when: 'heroTargeted' }, targeting: 'nearestEnemy', details: { hpCost: false, summon: false, lifesteal: false } },
  { id: 'dem_base_chaos', name: 'Демонический хаос', slot: 'ultimate', mechanic: 'timed_front_arc_fear', trigger: group(2, 4), targeting: 'self', details: { summon: false, fireTrails: false, hpSacrifice: false, invulnerability: false } },
];

function bindingForClass(hero: HeroClassId, kitId: string, draft: Draft): HeroAbilityDefinition {
  return {
    heroId: hero,
    heroClass: hero,
    baseKitId: kitId,
    abilityId: draft.id,
    name: draft.name,
    slot: draft.slot,
    mechanic: draft.mechanic,
    trigger: draft.trigger,
    targeting: draft.targeting ?? (draft.slot === 'passive' || draft.targeting === 'self' ? 'self' : 'nearestEnemy'),
    priority: draft.priority ?? (draft.slot === 'ultimate' ? 30 : draft.slot === 'short' ? 10 : 0),
    combat: true,
    ...(draft.details ? { details: draft.details } : {}),
  };
}

export const HERO_BASE_CLASS_ABILITY_BINDINGS: readonly HeroAbilityDefinition[] = HERO_BASE_KITS.flatMap((kit) => {
  const ids = [kit.passiveId, ...kit.shortIds, kit.ultimateId];
  return ids.map((id) => {
    const draft = drafts.find((candidate) => candidate.id === id);
    if (!draft) throw new Error(`missing base-kit draft '${id}'`);
    return bindingForClass(kit.hero, kit.id, draft);
  });
});

function passive(id: string): AbilityDef {
  return { id, damageType: 'pure', baseAmount: 0, targeting: 'self', autoCast: false };
}

function buff(id: string, cooldownMs: number, statusId: string): AbilityDef {
  return {
    id, damageType: 'pure', baseAmount: 0, cooldownMs, targeting: 'self',
    selfStatusIds: [statusId], autoCast: true,
  };
}

export const HERO_BASE_CLASS_STATUSES: readonly StatusDef[] = [
  { id: 'war_base_reach', kind: 'blessing', durationMs: 1200, stacking: 'refresh', factionTarget: 'allied' },
  { id: 'war_base_iron_front', kind: 'blessing', durationMs: 4000, stacking: 'refresh', factionTarget: 'allied' },
  { id: 'rog_base_flurry', kind: 'blessing', durationMs: 3500, stacking: 'refresh', factionTarget: 'allied' },
  { id: 'mag_base_barrier', kind: 'shield', durationMs: 250, stacking: 'refresh', factionTarget: 'allied' },
  { id: 'mag_base_reserve', kind: 'blessing', durationMs: 1600, stacking: 'refresh', factionTarget: 'allied' },
  // Fear is deliberately not a stun/root modifier. Cast control reads its timer;
  // the status is the serializable/readable combat marker.
  { id: 'dem_base_fear', kind: 'curse', durationMs: 1200, stacking: 'refresh', factionTarget: 'opposing' },
  { id: 'dem_base_chaos', kind: 'blessing', durationMs: 4000, stacking: 'refresh', factionTarget: 'allied' },
];

export const HERO_BASE_CLASS_ABILITIES: readonly AbilityDef[] = [
  passive('war_base_motion'),
  {
    id: 'war_base_turn', attackType: 'melee', damageType: 'physical', baseAmount: 30,
    cooldownMs: 1400, range: 2.4, areaRadius: 2.4, areaOrigin: 'caster', arcDeg: 120,
    targeting: 'nearestEnemy', animationId: 'slash', autoCast: true,
  },
  buff('war_base_reach', 2200, 'war_base_reach'),
  buff('war_base_iron_front', 6500, 'war_base_iron_front'),

  passive('rog_base_combo'),
  {
    id: 'rog_base_interrupt', attackType: 'melee', damageType: 'physical', baseAmount: 8,
    cooldownMs: 1800, range: 2.2, targeting: 'nearestEnemy', animationId: 'slash', autoCast: true,
  },
  {
    id: 'rog_base_killchain', attackType: 'melee', damageType: 'physical', baseAmount: 14, hits: 2,
    cooldownMs: 900, range: 2.0, targeting: 'nearestEnemy', animationId: 'slash', autoCast: true,
  },
  buff('rog_base_flurry', 6000, 'rog_base_flurry'),

  passive('mag_base_charge'),
  buff('mag_base_barrier', 2400, 'mag_base_barrier'),
  // Reserve is an event-driven short ability. Its definition owns the automatic
  // cooldown identity; the damage hook applies the one-bolt recharge state.
  { id: 'mag_base_reserve', damageType: 'pure', baseAmount: 0, cooldownMs: 1800, targeting: 'self', autoCast: true },
  { id: 'mag_base_timelock', damageType: 'pure', baseAmount: 0, cooldownMs: 7000, targeting: 'self', autoCast: true },

  passive('dem_base_dread'),
  { id: 'dem_base_roar', damageType: 'pure', baseAmount: 0, cooldownMs: 5200, targeting: 'self', autoCast: true },
  {
    id: 'dem_base_counter', attackType: 'melee', damageType: 'cursed', baseAmount: 18,
    cooldownMs: 1600, range: 2.1, targeting: 'nearestEnemy', appliesStatusIds: ['dem_base_fear'],
    animationId: 'slash', autoCast: true,
  },
  buff('dem_base_chaos', 6500, 'dem_base_chaos'),
];
