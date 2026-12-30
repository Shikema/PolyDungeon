// game/content/manual.ts
// Inventory for the separate manual-test range. These are existing content ids,
// not new enemy or AI definitions.

import { FIELD_SUMMONS } from './field.js';

export const MANUAL_ENEMY_DEF_IDS = [
  'training_dummy',
  'dummy',
  'trial_guard',
  'trial_biped',
  'trial_quadruped',
  'trial_flyer',
  'trial_crawler',
  'warden',
] as const;

export const MANUAL_SUMMON_DEF_IDS: string[] = FIELD_SUMMONS.map((def) => def.id);

const LABELS: Record<string, string> = {
  training_dummy: 'Dummy',
  dummy: 'Legacy dummy',
  trial_guard: 'Sentinel',
  trial_biped: 'Biped',
  trial_quadruped: 'Quadruped',
  trial_flyer: 'Flyer',
  trial_crawler: 'Crawler',
  warden: 'Boss entity',
  adjutant: 'Adjutant',
  acid_pool: 'Acid pool',
  frost_totem: 'Frost totem',
  spike_trap: 'Spike trap',
  lava_pool: 'Lava pool',
};

export const MANUAL_DEBUG_ACTOR_BUTTONS: Array<{ defId: string; label: string }> = [
  ...MANUAL_ENEMY_DEF_IDS,
  ...MANUAL_SUMMON_DEF_IDS,
].map((defId) => ({ defId, label: `Summon ${LABELS[defId] ?? defId}` }));
