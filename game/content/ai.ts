// game/content/ai.ts
// Shared, data-only AI configuration for ordinary enemies in the multi-scene map.
// The patterns themselves remain in field.ts so the basic and full profiles use the
// same authored combat content rather than a parallel rules implementation.

import type { ActorAiDef } from '../../engine/core/definitions.js';

/** Non-summoning phase-1 patterns suitable for ordinary debug-summoned enemies. */
export const WORLD_BASIC_PATTERN_IDS = ['cleave', 'quake', 'cross'] as const;

export function basicAi(): ActorAiDef {
  return { profile: 'basic', patternIds: [...WORLD_BASIC_PATTERN_IDS] };
}
