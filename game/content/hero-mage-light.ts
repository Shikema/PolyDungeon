// Bounded player vertical slice for Mage -> Света.
//
// The iterative skillset draft and hero-kits.ts are authoritative for this kit:
// a holy ray with a blessed hero, cleanse plus bounded healing, and an ultimate
// cleanse/heal with a brief damage-reduction shield once per encounter. The
// resonance passive and Mage kits outside the two bounded slices remain metadata-only. Numeric values
// are provisional playtest starting points, not final balance approval; enemy adaptations are separate
// content and do not approve player balance. All effects use the normal AbilityDef/combat pipeline.

import type { AbilityDef, StatusDef } from '../../engine/core/definitions.js';
import type { ProjectileDef } from '../../engine/core/projectile.js';

// The ray intentionally uses the canonical `blessed` id authored in hero-kits.ts.
// The ultimate shield gets a player-only id so it cannot trigger the shared
// blessed/smoke_veil reaction. Neither buff is invulnerability or untargetability.
export const HERO_LIGHT_STATUSES: readonly StatusDef[] = [
  {
    id: 'mag_light_shield',
    kind: 'shield',
    durationMs: 1800,
    stacking: 'refresh',
    factionTarget: 'allied',
    modifiers: { damageTakenMult: 0.7 },
  },
];

export const HERO_LIGHT_PROJECTILES: readonly ProjectileDef[] = [
  {
    id: 'hero_light_ray',
    speed: 20,
    radius: 0.16,
    lifetimeMs: 900,
    range: 12,
    pierce: false,
    collideWithObstacles: true,
    viewColor: 0xfef08a,
  },
];

export const HERO_LIGHT_ABILITIES: readonly AbilityDef[] = [
  {
    id: 'mag_light_ray',
    attackType: 'projectile',
    projectileId: 'hero_light_ray',
    damageType: 'holy',
    baseAmount: 18,
    cooldownMs: 2000,
    range: 12,
    targeting: 'nearestEnemy',
    requireLineOfSight: true,
    selfStatusIds: ['blessed'],
    animationId: 'arc_bolt_cast',
    autoCast: true,
  },
  {
    id: 'mag_light_heal',
    damageType: 'holy',
    baseAmount: 0,
    cooldownMs: 3200,
    targeting: 'self',
    cleanseDebuffs: true,
    healAmount: 16,
    healingCap: 40,
    animationId: 'arc_bolt_cast',
    autoCast: true,
  },
  {
    id: 'mag_light_last_light',
    damageType: 'holy',
    baseAmount: 0,
    cooldownMs: 8000,
    targeting: 'self',
    cleanseDebuffs: true,
    healAmount: 30,
    selfStatusIds: ['mag_light_shield'],
    // The scheduler and direct activation both enforce this serializable guard.
    // It is deliberately not represented by the ordinary cooldown alone.
    oncePerEncounter: true,
    animationId: 'arc_bolt_cast',
    autoCast: true,
  },
];
