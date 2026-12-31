// Small authored skill vertical slice used by both session adapters.
// These are content data, not a generated all-pairs catalog. The two recipes form
// one bounded chain; all other skill pairs intentionally have no recipe.

import type { AbilityDef } from '../../engine/core/definitions.js';
import type { ProjectileDef } from '../../engine/core/projectile.js';
import type { SkillProgressionDef, SkillSynergyDef } from '../../engine/core/skillset.js';

export const SKILL_PROJECTILES: ProjectileDef[] = [
  { id: 'frost_bolt', speed: 16, radius: 0.16, lifetimeMs: 900, range: 11, pierce: false, collideWithObstacles: true, viewColor: 0x38bdf8 },
  { id: 'surge_bolt', speed: 20, radius: 0.2, lifetimeMs: 800, range: 12, pierce: false, collideWithObstacles: true, viewColor: 0xa78bfa },
  { id: 'tempest_bolt', speed: 24, radius: 0.22, lifetimeMs: 750, range: 13, pierce: true, collideWithObstacles: true, viewColor: 0xf0abfc },
];

export const SKILL_ABILITIES: AbilityDef[] = [
  {
    id: 'frost_bolt',
    attackType: 'projectile',
    projectileId: 'frost_bolt',
    damageType: 'magical',
    element: 'ice',
    baseAmount: 8,
    cooldownMs: 900,
    range: 11,
    targeting: 'nearestEnemy',
    requireLineOfSight: true,
    appliesStatusIds: ['chilled'],
  },
  {
    id: 'arc_surge',
    attackType: 'projectile',
    projectileId: 'surge_bolt',
    damageType: 'magical',
    element: 'lightning',
    baseAmount: 14,
    cooldownMs: 700,
    range: 12,
    targeting: 'nearestEnemy',
    requireLineOfSight: true,
  },
  {
    id: 'tempest_surge',
    attackType: 'projectile',
    projectileId: 'tempest_bolt',
    damageType: 'magical',
    element: 'lightning',
    baseAmount: 18,
    cooldownMs: 550,
    range: 13,
    targeting: 'nearestEnemy',
    requireLineOfSight: true,
  },
];

export const SKILL_PROGRESSIONS: SkillProgressionDef[] = [
  {
    id: 'ember_ward',
    maxLevel: 3,
    levels: [
      { level: 1, passive: { damageDealtMult: 1.1 } },
      { level: 2, passive: { damageDealtMult: 1.2 } },
      { level: 3, passive: { damageDealtMult: 1.35 } },
    ],
  },
  {
    id: 'frost_bolt',
    abilityId: 'frost_bolt',
    maxLevel: 3,
    levels: [
      { level: 1, ability: { baseAmount: 8, cooldownMs: 900 }, trigger: { when: 'targetInRange', cooldownMs: 1000 } },
      { level: 2, ability: { baseAmount: 10, cooldownMs: 750 }, trigger: { when: 'targetInRange', cooldownMs: 800 } },
      { level: 3, ability: { baseAmount: 13, cooldownMs: 600 }, trigger: { when: 'targetInRange', cooldownMs: 600 } },
    ],
  },
  {
    id: 'arc_surge',
    abilityId: 'arc_surge',
    maxLevel: 1,
    synergyOnly: true,
    levels: [
      {
        level: 1,
        passive: { damageDealtMult: 1.05 },
        ability: { baseAmount: 14, cooldownMs: 700 },
        // The authored follow-up waits for frost's explicit chilled status.
        trigger: { when: 'statusActive', statusId: 'chilled', cooldownMs: 700 },
      },
    ],
  },
  {
    id: 'tempest_surge',
    abilityId: 'tempest_surge',
    maxLevel: 1,
    synergyOnly: true,
    levels: [
      {
        level: 1,
        ability: { baseAmount: 18, cooldownMs: 550 },
        trigger: { when: 'targetInRange', cooldownMs: 900 },
      },
    ],
  },
];

export const SKILL_SYNERGIES: SkillSynergyDef[] = [
  {
    id: 'arc_surge', inputs: ['ember_ward', 'frost_bolt'], resultAbilityId: 'arc_surge', maxDepth: 1,
    requiredLevels: { ember_ward: 2, frost_bolt: 1 },
  },
  {
    id: 'tempest_surge', inputs: ['arc_surge', 'frost_bolt'], resultAbilityId: 'tempest_surge', maxDepth: 2,
    // Keep the base-skill cost explicit as well as the recursive input: an old save
    // cannot bypass the arc_surge gate by already owning its result.
    requiredLevels: { ember_ward: 2, frost_bolt: 2 },
  },
];
