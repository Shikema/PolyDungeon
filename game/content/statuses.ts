// game/content/statuses.ts
// Shared curse/blessing content for both the regular world and the legacy field.
// The multipliers are explicit content values; the engine only reads them.

import type { StatusDef } from '../../engine/core/definitions.js';

export const CURSED_STATUS: StatusDef = {
  id: 'cursed',
  kind: 'curse',
  durationMs: 10_000,
  stacking: 'refresh',
  factionTarget: 'opposing',
  modifiers: {
    damageDealtMult: 0.8,
    damageTakenMult: 1.3,
  },
};

export const BLESSED_STATUS: StatusDef = {
  id: 'blessed',
  kind: 'blessing',
  durationMs: 10_000,
  stacking: 'refresh',
  factionTarget: 'allied',
  modifiers: {
    damageDealtMult: 1.2,
    damageTakenMult: 0.8,
  },
};

export const CURSE_BLESS_STATUSES: StatusDef[] = [CURSED_STATUS, BLESSED_STATUS];

/**
 * Q8 punish stun: three direct player hits in one recovery window apply this to
 * ordinary mobs (full duration) and elites (half duration via an explicit
 * `duration` override). Bosses are immune and never receive it from the rule.
 */
export const STAGGERED_STATUS: StatusDef = {
  id: 'staggered',
  kind: 'stun',
  durationMs: 1000,
  stacking: 'refresh',
  modifiers: { speedMult: 0, damageTakenMult: 1.25 },
};

export const Q8_STATUSES: StatusDef[] = [STAGGERED_STATUS];
