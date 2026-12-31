// Debug-only mass-AI/projectile benchmark content.
//
// This room is deliberately unrealistic. Its definitions are registered on a fresh
// stress session, never added to the normal encounter catalog, and its motion/cadence
// values are benchmark controls rather than gameplay-balance requirements.

import type { MapDefinition, MapRect } from '../../engine/core/map.js';
import type { AbilityDef, ActorDef } from '../../engine/core/definitions.js';
import type { ProjectileDef } from '../../engine/core/projectile.js';
import { MAP_DEFINITION, type MapContent } from './map.js';

export const STRESS_DEFAULT_COUNT = 1000;
export const STRESS_MAX_COUNT = 1000;
export const STRESS_DEFAULT_FIRE_EVERY_MS = 1000;
export const STRESS_ABILITY_ID = 'debug_stress_bolt';
export const STRESS_PROJECTILE_ID = 'debug_stress_bolt';

export interface StressRoomOptions {
  /** Defaults to the requested 1000-enemy worst case; smaller values are useful for smoke tests. */
  count?: number;
  /** Debug cadence only. Zero means an attempt every fixed step; there is no projectile cap. */
  fireEveryMs?: number;
}

export interface StressRoomState {
  /** Canonical actor ids; actor objects remain owned by World/MapRuntime. */
  actorIds: string[];
  fireEveryMs: number;
  shotsFired: number;
  rejectedShots: number;
  startedAtMs: number;
  lastShotAtMs?: number;
}

export const STRESS_ROOM_BOUNDS: MapRect = { minX: -24, minY: -18, maxX: 24, maxY: 22 };

const STRESS_DEFINITION: MapDefinition = {
  id: 'debug_stress_room',
  bounds: { ...STRESS_ROOM_BOUNDS },
  cellSize: 1,
  physics: { ...MAP_DEFINITION.physics },
  segments: [
    { id: 'stress_floor', rect: { ...STRESS_ROOM_BOUNDS }, elevation: 0 },
  ],
};

/** A separate flat room keeps terrain deformation and authored encounter zones out of the benchmark. */
export const STRESS_CONTENT: MapContent = {
  definition: STRESS_DEFINITION,
  spawn: { x: 0, y: 18 },
  zones: [],
  labels: [
    { id: 'stress_title', text: 'DEBUG STRESS ROOM · FULL AI + PROJECTILES', pos: { x: 0, y: -16 }, color: '#fbbf24', size: 0.8 },
  ],
  obstacles: [],
  rangedAutoAttack: false,
  debugSummons: false,
};

export const STRESS_ENEMY_DEF: ActorDef = {
  id: 'debug_stress_enemy',
  kind: 'enemy',
  team: 'enemy',
  maxHp: 100_000,
  radius: 0.35,
  speed: 1.2,
  ai: {
    // Full profile exercises the ordinary AI decision/controller path. The pattern
    // pool is intentionally small so projectile load remains observable.
    profile: 'full',
    patternIds: ['cleave', 'quake', 'cross'],
  },
  abilityIds: [STRESS_ABILITY_ID],
};

/** Benchmark-only projectile motion; normal arc_bolt and encounter balance are unchanged. */
export const STRESS_PROJECTILE: ProjectileDef = {
  id: STRESS_PROJECTILE_ID,
  speed: 24,
  radius: 0.18,
  lifetimeMs: 3000,
  range: 48,
  pierce: false,
  collideWithObstacles: true,
  viewColor: 0xf59e0b,
};

export function makeStressAbility(fireEveryMs: number): AbilityDef {
  return {
    id: STRESS_ABILITY_ID,
    attackType: 'projectile',
    projectileId: STRESS_PROJECTILE_ID,
    damageType: 'magical',
    element: 'lightning',
    baseAmount: 1,
    cooldownMs: fireEveryMs,
    castTimeMs: 0,
    // The room is smaller than the projectile range; no range/LOS restriction is
    // added to the debug driver. Actual swept collision still applies on every tick.
    targeting: 'nearestEnemy',
    requireLineOfSight: false,
    autoCast: true,
    animationId: 'arc_bolt_cast',
  };
}
