// Combat-ready enemy adaptations of the authored subclass kits.
//
// Player bindings in hero-kits.ts remain metadata-only except for the explicitly
// bounded Mage rotation/Light and Warrior slices. These definitions are registered only for enemy actors
// that explicitly opt into `ai.profile: 'abilities'`, in a separate registry from the
// player combat definitions. IDs are derived from HERO_KITS so an enemy can never
// silently borrow another subclass's ability. Numeric values are provisional enemy
// playtest data, not approval of player subclass balance or mechanics.

import type {
  AbilityDef,
  AbilityTargetMode,
  ActorDef,
  KnockbackSpec,
  PullSpec,
  StatusDef,
  SummonSpec,
} from '../../engine/core/definitions.js';
import type { DamageType, Element } from '../../engine/core/types.js';
import type { ProjectileDef } from '../../engine/core/projectile.js';
import { HERO_ABILITY_DEFINITIONS, HERO_KITS } from './hero-kits.js';

export interface SubclassEnemyAbilityDraft {
  damageType: DamageType;
  amount: number;
  element?: Element;
  kind?: 'melee' | 'projectile' | 'instant' | 'self';
  range?: number;
  radius?: number;
  areaOrigin?: 'target' | 'caster';
  arc?: number;
  hits?: number;
  knockback?: KnockbackSpec;
  pull?: PullSpec;
  targeting?: AbilityTargetMode;
  supportTargeting?: 'self' | 'nearestAlly';
  statuses?: string[];
  selfStatuses?: string[];
  cleanse?: string[];
  remove?: string[];
  heal?: number;
  selfDamage?: number;
  summon?: SummonSpec[];
  /** Optional ability-authored active-summon limit; absent is unlimited. */
  summonCap?: number;
  summonStatuses?: string[];
  cooldown?: number;
  cast?: number;
  projectile?: Partial<ProjectileDef>;
}

interface KitContent {
  abilities: AbilityDef[];
  projectiles: ProjectileDef[];
}

function activeIds(kitId: string): readonly [string, string, string] {
  const kit = HERO_KITS.find((candidate) => candidate.id === kitId);
  if (!kit) throw new Error(`unknown subclass kit '${kitId}'`);
  return [kit.shortIds[0], kit.shortIds[1], kit.ultimateId];
}

/** The three non-passive abilities available to each subclass's enemies. */
export const SUBCLASS_ENEMY_ACTIVE_ABILITY_IDS: Readonly<Record<string, readonly [string, string, string]>> =
  Object.fromEntries(HERO_KITS.map((kit) => [kit.id, activeIds(kit.id)]));

const KIT_BINDINGS = new Map(HERO_ABILITY_DEFINITIONS.map((binding) => [binding.abilityId, binding]));

function makeKit(kitId: string, color: number, drafts: readonly SubclassEnemyAbilityDraft[]): KitContent {
  const ids = activeIds(kitId);
  if (drafts.length !== 3) throw new Error(`subclass '${kitId}' needs three active enemy abilities`);
  const abilities: AbilityDef[] = [];
  const projectiles: ProjectileDef[] = [];
  drafts.forEach((draft, index) => {
    const id = ids[index];
    const kind = draft.kind ?? 'instant';
    const attackType = kind === 'projectile' ? 'projectile' : kind === 'melee' ? 'melee' : 'instant';
    const projectileId = kind === 'projectile' ? `${id}_projectile` : undefined;
    // The player binding is metadata-only, but its target mode is still the authored
    // shape of the attack. Enemy adaptations inherit it unless a draft explicitly
    // overrides the delivery (for example, a volley converted to a ground point).
    const targeting = draft.targeting
      ?? KIT_BINDINGS.get(id)?.targeting
      ?? (kind === 'self' ? 'self' : 'nearestEnemy');
    const range = draft.range ?? (kind === 'projectile' ? draft.projectile?.range ?? 12 : kind === 'melee' ? 2.5 : 10);
    const ability: AbilityDef = {
      id,
      damageType: draft.damageType,
      ...(draft.element !== undefined ? { element: draft.element } : {}),
      baseAmount: draft.amount,
      attackType,
      ...(projectileId !== undefined ? { projectileId } : {}),
      cooldownMs: draft.cooldown ?? (index === 2 ? 6500 : 2200),
      castTimeMs: draft.cast ?? (kind === 'projectile' ? 300 : 350),
      autoCast: true,
      ...(range > 0 || kind !== 'self' ? { range } : {}),
      ...(draft.radius !== undefined ? { areaRadius: draft.radius } : {}),
      ...(draft.areaOrigin !== undefined ? { areaOrigin: draft.areaOrigin } : {}),
      ...(draft.arc !== undefined ? { arcDeg: draft.arc } : {}),
      ...(draft.hits !== undefined ? { hits: draft.hits } : {}),
      ...(draft.knockback !== undefined ? { knockback: draft.knockback } : {}),
      ...(draft.pull !== undefined ? { pull: draft.pull } : {}),
      targeting,
      ...(draft.supportTargeting !== undefined ? { supportTargeting: draft.supportTargeting } : {}),
      requireLineOfSight: kind === 'projectile',
      animationId: `enemy_${id}`,
      ...(draft.statuses !== undefined ? { appliesStatusIds: [...draft.statuses] } : {}),
      ...(draft.selfStatuses !== undefined ? { selfStatusIds: [...draft.selfStatuses] } : {}),
      ...(draft.cleanse !== undefined ? { cleanseStatusIds: [...draft.cleanse] } : {}),
      ...(draft.remove !== undefined ? { removeStatusIds: [...draft.remove] } : {}),
      ...(draft.heal !== undefined ? { healAmount: draft.heal } : {}),
      ...(draft.selfDamage !== undefined ? { selfDamageFraction: draft.selfDamage } : {}),
      ...(draft.summon !== undefined ? { summon: draft.summon.map((spec) => ({ ...spec })) } : {}),
      ...(draft.summonCap !== undefined ? { summonCap: draft.summonCap } : {}),
      ...(draft.summonStatuses !== undefined ? { summonStatusIds: [...draft.summonStatuses] } : {}),
    };
    abilities.push(ability);
    if (kind === 'projectile' && projectileId) {
      projectiles.push({
        id: projectileId,
        speed: draft.projectile?.speed ?? 18,
        radius: draft.projectile?.radius ?? 0.18,
        lifetimeMs: draft.projectile?.lifetimeMs ?? 900,
        range: draft.projectile?.range ?? range,
        pierce: draft.projectile?.pierce ?? false,
        collideWithObstacles: draft.projectile?.collideWithObstacles ?? true,
        viewColor: draft.projectile?.viewColor ?? color,
      });
    }
  });
  return { abilities, projectiles };
}

const CLEANSE = ['cursed', 'bleeding', 'burning', 'rog_hunted', 'rooted', 'taunted', 'vulnerable', 'cursed_blood', 'webbed'];

const KIT_CONTENT: readonly KitContent[] = [
  makeKit('war_berserk', 0xef4444, [
    { damageType: 'physical', amount: 18, kind: 'melee', statuses: ['bleeding'], cooldown: 1800 },
    { damageType: 'physical', amount: 14, range: 5, radius: 3.2, areaOrigin: 'caster', knockback: { distance: 1.4, durationMs: 220 }, statuses: ['rooted'], cooldown: 2400 },
    { damageType: 'physical', amount: 16, hits: 3, range: 5, radius: 4, areaOrigin: 'caster', statuses: ['bleeding'], cooldown: 6500, cast: 450 },
  ]),
  makeKit('war_guard', 0x94a3b8, [
    { damageType: 'physical', amount: 16, kind: 'melee', statuses: ['frozen'], selfStatuses: ['blessed'], cooldown: 2200 },
    { damageType: 'magical', amount: 8, range: 6, statuses: ['taunted'], selfStatuses: ['blessed'], cooldown: 2600 },
    { damageType: 'holy', amount: 12, range: 5, radius: 4.2, areaOrigin: 'caster', knockback: { distance: 1.8, durationMs: 250 }, selfStatuses: ['blessed'], cleanse: ['rooted', 'frozen'], heal: 12, supportTargeting: 'nearestAlly', cooldown: 7000 },
  ]),
  makeKit('war_paladin', 0xfde047, [
    { damageType: 'holy', amount: 18, kind: 'melee', statuses: ['cursed'], selfStatuses: ['blessed'], cooldown: 1800 },
    { damageType: 'holy', amount: 8, range: 4, radius: 2.8, areaOrigin: 'caster', heal: 18, cleanse: CLEANSE, statuses: ['vulnerable'], selfStatuses: ['blessed'], supportTargeting: 'nearestAlly', cooldown: 3000 },
    { damageType: 'holy', amount: 26, targeting: 'point', range: 10, radius: 3.5, statuses: ['cursed'], cooldown: 6500 },
  ]),
  makeKit('war_axe', 0xf97316, [
    { damageType: 'physical', amount: 20, kind: 'projectile', range: 12, statuses: ['bleeding'], projectile: { speed: 16, radius: 0.22, lifetimeMs: 1100, range: 12, pierce: true, viewColor: 0xf97316 }, cooldown: 2200 },
    { damageType: 'physical', amount: 16, range: 4, radius: 3.4, areaOrigin: 'caster', knockback: { distance: 1.5, durationMs: 220 }, statuses: ['rooted'], cooldown: 2400 },
    { damageType: 'physical', amount: 24, targeting: 'point', range: 11, radius: 4, knockback: { distance: 1.2, durationMs: 200 }, cooldown: 6500 },
  ]),
  makeKit('rog_assassin', 0x8b5cf6, [
    { damageType: 'physical', amount: 20, kind: 'melee', statuses: ['rog_hunted'], cooldown: 1800 },
    { damageType: 'magical', element: 'void', amount: 8, range: 4, radius: 3, areaOrigin: 'caster', statuses: ['chilled'], selfStatuses: ['smoke_veil'], supportTargeting: 'nearestAlly', cooldown: 3000, cast: 250 },
    { damageType: 'magical', element: 'void', amount: 24, targeting: 'point', range: 9, radius: 3.8, statuses: ['rog_hunted', 'vulnerable'], cooldown: 6500 },
  ]),
  makeKit('rog_ranger', 0x84cc16, [
    { damageType: 'physical', amount: 8, targeting: 'point', range: 9, radius: 2.4, statuses: ['rooted', 'rog_hunted'], cooldown: 2200 },
    { damageType: 'magical', amount: 6, targeting: 'point', range: 9, radius: 3.2, statuses: ['rooted', 'webbed'], cooldown: 2600 },
    { damageType: 'physical', amount: 28, kind: 'projectile', range: 14, statuses: ['rooted'], projectile: { speed: 24, radius: 0.16, lifetimeMs: 1000, range: 14, pierce: true, viewColor: 0x84cc16 }, cooldown: 6500 },
  ]),
  makeKit('rog_tamer', 0x22c55e, [
    { damageType: 'physical', amount: 0, targeting: 'self', range: 8, summon: [{ defId: 'unlock_rog_tamer_beast', count: 1, radius: 2.5, jitter: 0.5 }], selfStatuses: ['smoke_veil'], supportTargeting: 'nearestAlly', cooldown: 3000 },
    { damageType: 'physical', amount: 18, targeting: 'point', range: 9, radius: 2.8, knockback: { distance: 1.4, durationMs: 220 }, selfStatuses: ['blessed'], supportTargeting: 'nearestAlly', cooldown: 2200 },
    { damageType: 'physical', amount: 0, kind: 'self', summon: [{ defId: 'unlock_rog_tamer_beast', count: 3, radius: 3, jitter: 0.6 }], summonStatuses: ['haste'], cooldown: 7000, cast: 400 },
  ]),
  makeKit('rog_archer', 0x2dd4bf, [
    { damageType: 'physical', amount: 18, kind: 'projectile', range: 13, statuses: ['rog_hunted'], projectile: { speed: 22, radius: 0.16, lifetimeMs: 900, range: 13, pierce: true, viewColor: 0x2dd4bf }, cooldown: 1800 },
    { damageType: 'physical', amount: 14, range: 11, radius: 4.5, statuses: ['rooted'], cooldown: 2400 },
    { damageType: 'physical', amount: 22, targeting: 'point', range: 12, radius: 5, cooldown: 6500 },
  ]),
  makeKit('mag_elements', 0x67e8f9, [
    { damageType: 'magical', element: 'ice', amount: 18, targeting: 'point', range: 11, radius: 3.4, statuses: ['chilled'], cooldown: 2200 },
    { damageType: 'magical', element: 'fire', amount: 8, targeting: 'point', range: 10, radius: 3, statuses: ['burning'], summon: [{ defId: 'unlock_mag_elements_lava', count: 1, radius: 0, jitter: 0 }], cooldown: 2600 },
    { damageType: 'magical', element: 'lightning', amount: 24, range: 12, radius: 5, cooldown: 6500 },
  ]),
  makeKit('mag_light', 0xfef08a, [
    { damageType: 'holy', amount: 18, kind: 'projectile', range: 12, selfStatuses: ['blessed'], supportTargeting: 'nearestAlly', projectile: { speed: 20, radius: 0.16, lifetimeMs: 900, range: 12, viewColor: 0xfef08a }, cooldown: 2000 },
    { damageType: 'holy', amount: 8, range: 4, radius: 2.8, areaOrigin: 'caster', heal: 16, cleanse: CLEANSE, selfStatuses: ['blessed'], supportTargeting: 'nearestAlly', cooldown: 3200 },
    { damageType: 'holy', amount: 10, range: 4, radius: 3, areaOrigin: 'caster', heal: 30, cleanse: CLEANSE, selfStatuses: ['blessed', 'smoke_veil'], supportTargeting: 'nearestAlly', cooldown: 8000, cast: 450 },
  ]),
  makeKit('mag_dark', 0xa855f7, [
    { damageType: 'cursed', element: 'void', amount: 16, kind: 'projectile', range: 12, statuses: ['cursed'], projectile: { speed: 18, radius: 0.2, lifetimeMs: 900, range: 12, viewColor: 0xa855f7 }, cooldown: 1800 },
    { damageType: 'cursed', element: 'void', amount: 20, kind: 'melee', remove: ['cursed'], statuses: ['taunted'], cooldown: 2200 },
    { damageType: 'cursed', element: 'void', amount: 28, targeting: 'point', range: 10, radius: 4, statuses: ['cursed'], cooldown: 6500 },
  ]),
  makeKit('mag_spirit', 0xc4b5fd, [
    { damageType: 'cursed', element: 'void', amount: 0, targeting: 'self', range: 8, summon: [{ defId: 'unlock_mag_spirit', count: 1, radius: 2.5, jitter: 0.5 }], selfStatuses: ['smoke_veil'], supportTargeting: 'nearestAlly', cooldown: 3000 },
    { damageType: 'cursed', element: 'void', amount: 20, kind: 'projectile', range: 13, projectile: { speed: 22, radius: 0.18, lifetimeMs: 900, range: 13, pierce: true, viewColor: 0xc4b5fd }, cooldown: 2200 },
    { damageType: 'cursed', element: 'void', amount: 16, targeting: 'point', range: 10, radius: 3.5, statuses: ['cursed'], selfStatuses: ['blessed'], supportTargeting: 'nearestAlly', summon: [{ defId: 'unlock_mag_spirit', count: 2, radius: 3, jitter: 0.6 }], cooldown: 6500 },
  ]),
  makeKit('dem_gate', 0xf43f5e, [
    { damageType: 'cursed', amount: 14, kind: 'melee', summon: [{ defId: 'unlock_dem_gate_cerberus', count: 1, radius: 2, jitter: 0.4 }], cooldown: 3000 },
    { damageType: 'cursed', element: 'void', amount: 12, kind: 'projectile', range: 11, statuses: ['cursed'], summon: [{ defId: 'unlock_dem_gate_succubus', count: 1, radius: 2, jitter: 0.4 }], projectile: { speed: 16, radius: 0.2, lifetimeMs: 850, range: 11, viewColor: 0xf43f5e }, cooldown: 3200 },
    { damageType: 'magical', element: 'fire', amount: 22, targeting: 'point', range: 9, radius: 3.2, statuses: ['burning'], summon: [{ defId: 'unlock_dem_gate_chaos_rider', count: 1, radius: 2.5, jitter: 0.5 }], cooldown: 7000 },
  ]),
  makeKit('dem_necro', 0xd6d3d1, [
    { damageType: 'cursed', amount: 16, kind: 'projectile', range: 12, statuses: ['cursed'], projectile: { speed: 17, radius: 0.2, lifetimeMs: 900, range: 12, viewColor: 0xd6d3d1 }, cooldown: 1800 },
    { damageType: 'cursed', amount: 8, targeting: 'point', range: 9, radius: 2.5, statuses: ['cursed'], summon: [{ defId: 'unlock_dem_necro_risen', count: 1, radius: 2, jitter: 0.4 }], cooldown: 3000 },
    { damageType: 'cursed', amount: 10, targeting: 'point', range: 10, radius: 3.5, statuses: ['rooted'], summon: [{ defId: 'unlock_dem_necro_vortex', count: 1, radius: 0, jitter: 0 }], cooldown: 6500 },
  ]),
  makeKit('dem_blood', 0xbe123c, [
    { damageType: 'cursed', amount: 20, targeting: 'point', range: 9, radius: 3.5, statuses: ['vulnerable'], cooldown: 2200 },
    { damageType: 'cursed', amount: 14, kind: 'melee', statuses: ['cursed_blood'], selfStatuses: ['blessed'], supportTargeting: 'nearestAlly', cooldown: 2400 },
    { damageType: 'cursed', amount: 26, range: 5, radius: 4, areaOrigin: 'caster', statuses: ['cursed_blood'], selfDamage: 0.25, cooldown: 7000, cast: 400 },
  ]),
  makeKit('dem_arch', 0xff5722, [
    { damageType: 'physical', amount: 26, kind: 'melee', statuses: ['rooted'], cooldown: 1800 },
    { damageType: 'magical', element: 'fire', amount: 18, range: 6, radius: 6, areaOrigin: 'caster', arc: 70, statuses: ['burning'], cooldown: 2400 },
    { damageType: 'magical', element: 'fire', amount: 20, range: 5, radius: 4.5, areaOrigin: 'caster', statuses: ['burning'], summon: [{ defId: 'unlock_dem_arch_fire_trail', count: 3, radius: 3, jitter: 0.5 }], cooldown: 7000, cast: 450 },
  ]),
];

export const SUBCLASS_ENEMY_ABILITIES: readonly AbilityDef[] = KIT_CONTENT.flatMap((content) => content.abilities);
// The lava hazard predates the player rotation kit and keeps its own enemy-only
// pulse definition. It is not one of the 48 active kit abilities and is never a
// player acquisition or hero binding.
export const SUBCLASS_ENEMY_HAZARD_ABILITIES: readonly AbilityDef[] = [
  {
    id: 'mag_elements_lava_puddle',
    damageType: 'magical',
    element: 'fire',
    baseAmount: 8,
    attackType: 'instant',
    targeting: 'point',
    range: 10,
    areaRadius: 3,
    areaOrigin: 'target',
    appliesStatusIds: ['burning'],
    cooldownMs: 2600,
    castTimeMs: 350,
    autoCast: true,
    animationId: 'enemy_mag_elements_lava_puddle',
  },
];
export const SUBCLASS_ENEMY_PROJECTILES: readonly ProjectileDef[] = KIT_CONTENT.flatMap((content) => content.projectiles);

/** Additional statuses used only by these enemy adaptations; shared statuses stay in map.ts. */
export const SUBCLASS_ENEMY_STATUSES: readonly StatusDef[] = [
  {
    id: 'bleeding', kind: 'burn', durationMs: 4000, maxStacks: 3, factionTarget: 'opposing',
    tick: { everyMs: 1000, amount: 2, damageType: 'physical' },
    reactions: [{
      withStatusId: 'rooted', removeStatusIds: ['bleeding', 'rooted'], applyStatusIds: ['vulnerable'],
      damage: { amount: 4, damageType: 'physical' }, sameSubclassOnly: true, differentSourceOnly: true,
    }],
  },
  { id: 'rooted', kind: 'stun', durationMs: 1200, factionTarget: 'opposing', modifiers: { speedMult: 0 } },
  {
    id: 'rog_hunted', kind: 'curse', durationMs: 6000, factionTarget: 'opposing', modifiers: { damageTakenMult: 1.1 },
    reactions: [
      {
        withStatusId: 'rooted', removeStatusIds: ['rooted'], applyStatusIds: ['vulnerable'],
        damage: { amount: 4, damageType: 'physical' }, sameSubclassOnly: true, differentSourceOnly: true,
      },
      {
        withStatusId: 'webbed', removeStatusIds: ['webbed'], applyStatusIds: ['vulnerable'],
        damage: { amount: 4, damageType: 'physical' }, sameSubclassOnly: true, differentSourceOnly: true,
      },
      {
        withStatusId: 'chilled', removeStatusIds: ['chilled'], applyStatusIds: ['vulnerable'],
        damage: { amount: 4, damageType: 'magical', element: 'void' }, sameSubclassOnly: true, differentSourceOnly: true,
      },
    ],
  },
  { id: 'taunted', kind: 'curse', durationMs: 3000, factionTarget: 'opposing', modifiers: { damageDealtMult: 0.75 } },
  { id: 'vulnerable', kind: 'curse', durationMs: 4000, factionTarget: 'opposing', modifiers: { damageTakenMult: 1.25 } },
  {
    id: 'cursed_blood', kind: 'curse', durationMs: 5000, maxStacks: 3, factionTarget: 'opposing',
    tick: { everyMs: 1200, amount: 2, damageType: 'cursed' }, modifiers: { damageTakenMult: 1.1 },
    reactions: [{
      withStatusId: 'vulnerable', removeStatusIds: ['vulnerable'], applyStatusIds: ['cursed_blood'],
      damage: { amount: 4, damageType: 'cursed' }, sameSubclassOnly: true, differentSourceOnly: true,
    }],
  },
  { id: 'webbed', kind: 'curse', durationMs: 2500, factionTarget: 'opposing', modifiers: { speedMult: 0.4, damageTakenMult: 1.1 } },
  { id: 'smoke_veil', kind: 'shield', durationMs: 1800, factionTarget: 'allied', modifiers: { damageTakenMult: 0.65 } },
  { id: 'haste', kind: 'buff', durationMs: 3000, factionTarget: 'allied', modifiers: { speedMult: 1.25 } },
];

function summonMinion(id: string, abilityId: string, subclassId: string, statusId?: string): ActorDef {
  return {
    id,
    name: id.replaceAll('unlock_', '').replaceAll('_', ' '),
    kind: 'minion',
    team: 'enemy',
    maxHp: 45,
    radius: 0.55,
    speed: 3.1,
    enemyKit: { subclassId },
    summonBehavior: {
      abilityId,
      attackEveryMs: 900,
      effectRange: 0.35,
      lifespanMs: 12000,
      ...(statusId !== undefined ? { statusId } : {}),
    },
  };
}

function summonHazard(id: string, abilityId: string, subclassId: string, statusId?: string): ActorDef {
  return {
    id,
    name: id.replaceAll('unlock_', '').replaceAll('_', ' '),
    kind: 'hazard',
    team: 'enemy',
    maxHp: 1,
    radius: 0.5,
    speed: 0,
    enemyKit: { subclassId },
    immuneTo: ['physical', 'magical', 'holy', 'cursed', 'pure'],
    summonBehavior: {
      abilityId,
      armMs: 400,
      pulseMs: 700,
      lifespanMs: 5000,
      effectRange: 2.4,
      ...(statusId !== undefined ? { statusId } : {}),
    },
  };
}

/** Summon actors are content dependencies, not additional unlock mobs/bosses. */
export const SUBCLASS_ENEMY_SUMMON_ACTOR_DEFS: readonly ActorDef[] = [
  summonMinion('unlock_rog_tamer_beast', 'rog_tamer_command', 'rog_tamer'),
  summonMinion('unlock_mag_spirit', 'mag_spirit_lance', 'mag_spirit'),
  summonMinion('unlock_dem_gate_cerberus', 'dem_gate_cerberus', 'dem_gate'),
  summonMinion('unlock_dem_gate_succubus', 'dem_gate_succubus', 'dem_gate', 'cursed'),
  summonMinion('unlock_dem_gate_chaos_rider', 'dem_gate_chaos_rider', 'dem_gate', 'burning'),
  summonMinion('unlock_dem_necro_risen', 'dem_necro_raise', 'dem_necro', 'cursed'),
  summonHazard('unlock_mag_elements_lava', 'mag_elements_lava_puddle', 'mag_elements', 'burning'),
  summonHazard('unlock_dem_necro_vortex', 'dem_necro_bone_vortex', 'dem_necro', 'rooted'),
  summonHazard('unlock_dem_arch_fire_trail', 'dem_arch_fire_breath', 'dem_arch', 'burning'),
];
