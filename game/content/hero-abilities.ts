// Temporary hero bindings for the first runtime slice.
// These bind the existing automatic basic attacks to the new presentation core;
// they do not add a second combat ability, a kit, a button, or a damage rule.
import type { HeroAbilityDefinition } from '../../engine/core/hero_abilities.js';

export const FIELD_HERO_ABILITIES: readonly HeroAbilityDefinition[] = [
  {
    heroId: 'hero',
    abilityId: 'slash',
    slot: 'basic',
    feedback: { color: 0x93c5fd, durationMs: 160 },
  },
  {
    heroId: 'hero',
    abilityId: 'arc_bolt',
    slot: 'basic',
    feedback: { color: 0x22d3ee, durationMs: 180 },
  },
];

export const MAP_HERO_ABILITIES: readonly HeroAbilityDefinition[] = [
  {
    heroId: 'world_hero',
    abilityId: 'slash',
    slot: 'basic',
    feedback: { color: 0x93c5fd, durationMs: 160 },
  },
  {
    heroId: 'world_hero',
    abilityId: 'arc_bolt',
    slot: 'basic',
    feedback: { color: 0x22d3ee, durationMs: 180 },
  },
];
