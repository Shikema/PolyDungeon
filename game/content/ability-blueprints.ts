// Authored blueprints for PolyDungeon's own generated ability roster.
// The generator expands these into plain definitions; it does not create runtime
// actors, rewards, currencies, drops or input controls.
//
// Diversity contract: active blueprints use different attackType values. The
// legacy mechanics are deliberately different as well: hook pulls on projectile
// impact, gravity_well pulls a caster-centred area, and anchor_chains immobilizes
// a melee target through the existing explicit status pipeline.

import type { AbilityBlueprint } from '../../engine/core/ability-generator.js';
import { generateAbilityRoster } from '../../engine/core/ability-generator.js';

export const GENERATED_ABILITY_SEED = 20261230;

export const ABILITY_BLUEPRINTS: AbilityBlueprint[] = [
  {
    id: 'hook',
    family: 'hook',
    tags: ['automatic', 'projectile', 'pull', 'legacy'],
    tier: 2,
    rarity: 'rare',
    weight: 6,
    slots: ['automatic'],
    maxLevel: 2,
    prerequisites: [],
    ability: {
      attackType: 'projectile',
      damageType: 'physical',
      element: 'lightning',
      baseAmount: 6,
      cooldownMs: 1100,
      range: 12,
      targeting: 'nearestEnemy',
      requireLineOfSight: true,
      pull: {
        maxRange: 12,
        requireLineOfSight: true,
        pullMs: 500,
        stopDistance: 2.4,
      },
      projectile: {
        speed: 20,
        radius: 0.18,
        lifetimeMs: 800,
        range: 12,
        pierce: false,
        collideWithObstacles: true,
        viewColor: 0x67e8f9,
      },
    },
    trigger: { when: 'targetInRange', cooldownMs: 1100 },
    growth: { amount: 2, cooldownMs: 100, triggerCooldownMs: 100 },
    minCooldownMs: 600,
    rolls: { amount: { min: 0, max: 1 }, cooldownMs: { min: -50, max: 50 } },
  },
  {
    id: 'gravity_well',
    family: 'gravity',
    tags: ['automatic', 'area', 'vortex', 'pull', 'legacy'],
    tier: 2,
    rarity: 'rare',
    weight: 5,
    slots: ['automatic'],
    maxLevel: 2,
    prerequisites: [{ skillId: 'ember_ward', minLevel: 1 }],
    ability: {
      attackType: 'instant',
      damageType: 'magical',
      element: 'void',
      baseAmount: 5,
      cooldownMs: 1600,
      range: 5.2,
      areaRadius: 5.2,
      areaOrigin: 'caster',
      targeting: 'nearestEnemy',
      appliesStatusIds: ['chilled'],
      pull: {
        maxRange: 5.2,
        requireLineOfSight: false,
        pullMs: 650,
        stopDistance: 1.6,
      },
    },
    trigger: { when: 'targetInRange', cooldownMs: 1600 },
    growth: { amount: 2, cooldownMs: 150, triggerCooldownMs: 150 },
    minCooldownMs: 800,
    rolls: { amount: { min: -1, max: 1 }, cooldownMs: { min: -100, max: 100 } },
  },
  {
    id: 'anchor_chains',
    family: 'anchor',
    tags: ['automatic', 'melee', 'control', 'immobilize', 'legacy'],
    tier: 3,
    rarity: 'epic',
    weight: 4,
    slots: ['automatic'],
    maxLevel: 2,
    prerequisites: [{ skillId: 'hook', minLevel: 1 }],
    ability: {
      attackType: 'melee',
      damageType: 'physical',
      baseAmount: 4,
      cooldownMs: 1300,
      range: 3.2,
      targeting: 'nearestEnemy',
      appliesStatusIds: ['frozen'],
    },
    trigger: { when: 'targetInRange', cooldownMs: 1300 },
    growth: { amount: 2, cooldownMs: 150, triggerCooldownMs: 150 },
    minCooldownMs: 700,
    rolls: { amount: { min: 0, max: 2 }, cooldownMs: { min: -50, max: 50 } },
  },
  {
    id: 'iron_bastion',
    family: 'ward',
    tags: ['passive', 'defense'],
    tier: 2,
    rarity: 'uncommon',
    weight: 7,
    slots: ['passive'],
    maxLevel: 3,
    prerequisites: [{ skillId: 'ember_ward', minLevel: 1 }],
    passiveLevels: [
      { damageTakenMult: 0.95 },
      { damageTakenMult: 0.9 },
      { damageTakenMult: 0.85 },
    ],
  },
  {
    id: 'windstep',
    family: 'mobility',
    tags: ['passive', 'speed'],
    tier: 1,
    rarity: 'common',
    weight: 6,
    slots: ['passive'],
    maxLevel: 2,
    prerequisites: [{ skillId: 'frost_bolt', minLevel: 1 }],
    passiveLevels: [{ speedMult: 1.08 }, { speedMult: 1.16 }],
  },
  {
    id: 'void_pact',
    family: 'void',
    tags: ['passive', 'offense', 'void'],
    tier: 3,
    rarity: 'epic',
    weight: 3,
    slots: ['passive'],
    maxLevel: 2,
    prerequisites: [{ skillId: 'gravity_well', minLevel: 1 }],
    passiveLevels: [{ damageDealtMult: 1.08 }, { damageDealtMult: 1.16 }],
  },
];

/** Fixed content seed keeps saves and live definition ids stable; other seeds are proposal variants. */
export const GENERATED_ABILITY_ROSTER = generateAbilityRoster(ABILITY_BLUEPRINTS, GENERATED_ABILITY_SEED);
