// Live automatic basic attacks for the four broad hero classes.
//
// These are separate from the 64 subclass bindings. Numeric values are provisional
// playtest balance and live in AbilityDef/ProjectileDef so the normal ability and
// combat pipelines remain authoritative. No ability buttons or directional input are
// added: the existing automatic attack adapter selects the current class's attack.

import type { AbilityDef } from '../../engine/core/definitions.js';
import type { ProjectileDef } from '../../engine/core/projectile.js';
import type { HeroClassId } from '../../engine/core/hero_abilities.js';

export const HERO_BASIC_PROJECTILES: readonly ProjectileDef[] = [
  {
    id: 'hero_arc_bolt',
    speed: 18,
    radius: 0.18,
    lifetimeMs: 800,
    range: 12,
    pierce: false,
    collideWithObstacles: true,
    viewColor: 0x38bdf8,
  },
];

export const HERO_BASIC_ABILITIES: readonly AbilityDef[] = [
  {
    id: 'war_basic_cleave',
    attackType: 'melee',
    damageType: 'physical',
    baseAmount: 30,
    cooldownMs: 420,
    range: 2.2,
    areaRadius: 2.4,
    areaOrigin: 'caster',
    arcDeg: 120,
    knockback: { distance: 1.2, durationMs: 180 },
    targeting: 'nearestEnemy',
    animationId: 'slash',
    autoCast: true,
  },
  {
    id: 'rog_basic_dual_slash',
    attackType: 'melee',
    damageType: 'physical',
    baseAmount: 14,
    hits: 2,
    cooldownMs: 350,
    range: 2.0,
    targeting: 'nearestEnemy',
    animationId: 'slash',
    autoCast: true,
  },
  {
    id: 'mag_basic_arcane_bolt',
    attackType: 'projectile',
    projectileId: 'hero_arc_bolt',
    damageType: 'magical',
    element: 'void',
    baseAmount: 16,
    cooldownMs: 500,
    range: 12,
    targeting: 'nearestEnemy',
    requireLineOfSight: true,
    animationId: 'arc_bolt_cast',
    autoCast: true,
  },
  {
    id: 'dem_basic_demon_claw',
    attackType: 'melee',
    damageType: 'cursed',
    baseAmount: 24,
    cooldownMs: 400,
    range: 1.9,
    targeting: 'nearestEnemy',
    animationId: 'slash',
    autoCast: true,
  },
];

export const HERO_BASIC_ABILITY_IDS: readonly string[] = HERO_BASIC_ABILITIES.map((ability) => ability.id);

export const HERO_BASIC_ABILITY_IDS_BY_CLASS: Readonly<Record<HeroClassId, string>> = {
  warrior: 'war_basic_cleave',
  rogue: 'rog_basic_dual_slash',
  mage: 'mag_basic_arcane_bolt',
  demonologist: 'dem_basic_demon_claw',
};
