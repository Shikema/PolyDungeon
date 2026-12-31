// Authored actors used by room presets. These are definitions only; normal map
// placements remain empty until a run or an explicit debug spawn materializes them.

import type { ActorDef } from '../../engine/core/definitions.js';
import { FIELD_DUMMY, FIELD_ELITE, FIELD_PATTERNS } from './field.js';

export const ROOM_TUTORIAL_DUMMY: ActorDef = {
  ...FIELD_DUMMY,
  id: 'tutorial_dummy',
  speed: 0,
};

export const ROOM_TUTORIAL_DUMMY_ALT: ActorDef = {
  ...FIELD_DUMMY,
  id: 'tutorial_dummy_alt',
  radius: 0.55,
  speed: 0,
};

export const ROOM_ELITE_DEF: ActorDef = {
  ...FIELD_ELITE,
  id: 'room_elite',
  ai: { profile: 'full', patternIds: FIELD_PATTERNS.map((pattern) => pattern.id) },
};

export const ROOM_MERCHANT_DEF: ActorDef = {
  id: 'room_merchant',
  kind: 'merchant',
  team: 'neutral',
  maxHp: 100,
  radius: 0.6,
  speed: 0,
};

export const ROOM_ACTOR_DEFS: ActorDef[] = [
  ROOM_TUTORIAL_DUMMY,
  ROOM_TUTORIAL_DUMMY_ALT,
  ROOM_ELITE_DEF,
  ROOM_MERCHANT_DEF,
];
