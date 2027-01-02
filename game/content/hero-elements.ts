// Live bounded vertical slice: Mage -> Четыре стихии.
// Only this Mage kit is implemented here; Warrior's separate slice lives in
// hero-warriors.ts. The remaining 44 rules outside those two slices stay metadata.
// Values below are provisional playtest balance, not a claim of final balance approval.

import type { AbilityDef, StatusDef } from '../../engine/core/definitions.js';
import type { ProjectileDef } from '../../engine/core/projectile.js';
import type { Element } from '../../engine/core/types.js';

export const HERO_ELEMENTS = ['fire', 'ice', 'lightning', 'void'] as const;
type HeroElement = (typeof HERO_ELEMENTS)[number];

const STATUS_BY_ELEMENT: Readonly<Record<HeroElement, string>> = {
  fire: 'burning',
  ice: 'chilled',
  lightning: 'mag_elements_lightning',
  void: 'cursed',
};

const PROJECTILE_COLOR: Readonly<Record<HeroElement, number>> = {
  fire: 0xf97316,
  ice: 0x67e8f9,
  lightning: 0xfde047,
  void: 0xa855f7,
};

export const HERO_ELEMENT_PROJECTILES: readonly ProjectileDef[] = HERO_ELEMENTS.map((element) => ({
  id: `hero_element_${element}_bolt`,
  speed: 18,
  radius: 0.18,
  lifetimeMs: 800,
  range: 12,
  pierce: false,
  collideWithObstacles: true,
  viewColor: PROJECTILE_COLOR[element],
}));

// Fire/ice/void reuse the existing authored statuses. Lightning gets a small,
// explicit slow rather than reusing the Q8 stagger rule (bosses remain immune to Q8).
export const HERO_ELEMENT_STATUSES: readonly StatusDef[] = [
  {
    id: 'mag_elements_lightning',
    kind: 'slow',
    durationMs: 1200,
    stacking: 'refresh',
    factionTarget: 'opposing',
    modifiers: { speedMult: 0.8 },
  },
];

function boltVariant(element: HeroElement): AbilityDef {
  return {
    id: `mag_elements_bolt_${element}`,
    attackType: 'projectile',
    projectileId: `hero_element_${element}_bolt`,
    damageType: 'magical',
    element,
    baseAmount: 10,
    cooldownMs: 900,
    range: 12,
    targeting: 'nearestEnemy',
    requireLineOfSight: true,
    appliesStatusIds: [STATUS_BY_ELEMENT[element]],
    animationId: 'arc_bolt_cast',
    // Internal variant: the base ability owns automatic access and cooldown.
    autoCast: false,
  };
}

function novaVariant(element: HeroElement): AbilityDef {
  return {
    id: `mag_elements_nova_${element}`,
    damageType: 'magical',
    element,
    baseAmount: 9,
    cooldownMs: 1400,
    range: 11,
    targeting: 'point',
    areaRadius: 2.4,
    areaOrigin: 'target',
    appliesStatusIds: [STATUS_BY_ELEMENT[element]],
    autoCast: false,
  };
}

function convergenceWave(element: HeroElement): AbilityDef {
  const shape: Record<HeroElement, Pick<AbilityDef, 'areaRadius' | 'areaOrigin' | 'arcDeg'>> = {
    fire: { areaRadius: 2.8, areaOrigin: 'target' },
    ice: { areaRadius: 2.4, areaOrigin: 'target', arcDeg: 120 },
    lightning: { areaRadius: 1.5, areaOrigin: 'target' },
    void: { areaRadius: 3.4, areaOrigin: 'caster' },
  };
  return {
    id: `mag_elements_convergence_${element}`,
    damageType: 'magical',
    element,
    baseAmount: 8,
    range: 12,
    targeting: 'point',
    ...shape[element],
    appliesStatusIds: [STATUS_BY_ELEMENT[element]],
    autoCast: false,
  };
}

const boltVariants = HERO_ELEMENTS.map(boltVariant);
const novaVariants = HERO_ELEMENTS.map(novaVariant);
const convergenceWaves = HERO_ELEMENTS.map(convergenceWave);

export const HERO_ELEMENT_ABILITIES: readonly AbilityDef[] = [
  {
    id: 'mag_elements_bolt',
    attackType: 'projectile',
    projectileId: 'hero_element_fire_bolt',
    damageType: 'magical',
    element: 'fire',
    baseAmount: 10,
    cooldownMs: 900,
    range: 12,
    targeting: 'nearestEnemy',
    requireLineOfSight: true,
    appliesStatusIds: ['burning'],
    animationId: 'arc_bolt_cast',
    autoCast: true,
    rotation: 'four-elements',
    rotationVariants: boltVariants.map((variant) => variant.id),
  },
  ...boltVariants,
  {
    id: 'mag_elements_nova',
    damageType: 'magical',
    element: 'fire',
    baseAmount: 9,
    cooldownMs: 1400,
    range: 11,
    targeting: 'point',
    areaRadius: 2.4,
    areaOrigin: 'target',
    appliesStatusIds: ['burning'],
    autoCast: true,
    rotation: 'four-elements',
    rotationVariants: novaVariants.map((variant) => variant.id),
  },
  ...novaVariants,
  {
    id: 'mag_elements_convergence',
    damageType: 'magical',
    element: 'fire',
    baseAmount: 0,
    cooldownMs: 7000,
    range: 12,
    targeting: 'point',
    areaRadius: 3,
    areaOrigin: 'target',
    autoCast: true,
    rotation: 'four-elements',
    directSequence: convergenceWaves.map((wave) => wave.id),
    animationId: 'arc_bolt_cast',
  },
  ...convergenceWaves,
];

// A compile-time guard keeps the data order aligned with the engine contract.
const _elementOrder: readonly Element[] = HERO_ELEMENTS;
void _elementOrder;
