// game/content/map.ts
// Directly authored replacement map content. There is deliberately no SceneCatalog,
// portal, or SceneDef conversion here. Gameplay zones are functional test triggers;
// presentation labels describe only those triggers and the real terrain.

import type { Vec2 } from '../../engine/core/math.js';
import type { MapDefinition, MapRect } from '../../engine/core/map.js';
import type { DamageType, Element } from '../../engine/core/types.js';
import type { Obstacle } from '../../engine/sim/world.js';
import { createEnemyAssembly } from '../../engine/core/assembly.js';
import type { AbilityDef, ActorDef, StatusDef } from '../../engine/core/definitions.js';
import {
  BOSS_ARENA_SPAWN,
  FIELD_ABILITIES,
  FIELD_BOSS,
  FIELD_DUMMY,
  FIELD_PATTERNS,
  FIELD_SUMMONS,
} from './field.js';
import { WORLD_BIPED, WORLD_CRAWLER, WORLD_FLYER, WORLD_QUADRUPED } from './skeletons.js';
import { CURSE_BLESS_STATUSES } from './statuses.js';
import { basicAi } from './ai.js';

export const MAP_PLAYER: ActorDef = {
  id: 'world_hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 6,
  abilityIds: ['slash', 'arc_bolt'],
};

export const MAP_DUMMY: ActorDef = {
  id: 'training_dummy', kind: 'enemy', team: 'enemy', maxHp: 60, radius: 0.6, speed: 1.8,
  ai: basicAi(),
};

export const MAP_LEGACY_DUMMY: ActorDef = { ...FIELD_DUMMY, ai: basicAi() };

export const MAP_GUARD: ActorDef = {
  id: 'trial_guard', kind: 'enemy', team: 'enemy', maxHp: 80, radius: 0.7, speed: 2.4,
  ai: basicAi(),
  assembly: createEnemyAssembly({
    id: 'trial_guard_sentinel',
    parts: [
      { id: 'core', shape: 'cylinder', offset: { x: 0, y: 0, z: 0.55 }, size: { x: 1.05, y: 0.9, z: 1.1 }, color: 0x475569 },
      { id: 'head', shape: 'sphere', offset: { x: 0, y: 0, z: 1.25 }, size: { x: 0.62, y: 0.62, z: 0.58 }, color: 0x94a3b8 },
      { id: 'visor', shape: 'box', offset: { x: 0, y: -0.31, z: 1.28 }, size: { x: 0.42, y: 0.12, z: 0.16 }, color: 0x22d3ee },
      { id: 'shoulder_left', shape: 'box', offset: { x: -0.68, y: 0, z: 0.82 }, size: { x: 0.38, y: 0.65, z: 0.5 }, color: 0x64748b },
      { id: 'shoulder_right', shape: 'box', offset: { x: 0.68, y: 0, z: 0.82 }, size: { x: 0.38, y: 0.65, z: 0.5 }, color: 0x64748b },
      { id: 'crest', shape: 'cone', offset: { x: 0, y: 0.08, z: 1.7 }, size: { x: 0.35, y: 0.45, z: 0.5 }, color: 0xf59e0b, rotationYDeg: 45 },
    ],
  }),
};

export const MAP_WARDEN: ActorDef = {
  ...FIELD_BOSS,
  ai: { profile: 'full', patternIds: FIELD_PATTERNS.map((pattern) => pattern.id) },
};

export const MAP_ACTOR_DEFS: ActorDef[] = [
  MAP_PLAYER,
  MAP_DUMMY,
  MAP_LEGACY_DUMMY,
  MAP_GUARD,
  WORLD_BIPED,
  WORLD_QUADRUPED,
  WORLD_FLYER,
  WORLD_CRAWLER,
  MAP_WARDEN,
  ...FIELD_SUMMONS,
];

export const MAP_STATUSES: StatusDef[] = [
  {
    id: 'chilled', kind: 'slow', durationMs: 2500,
    modifiers: { speedMult: 0.85 }, perStack: true, stunAtStacks: 5, freezeStatusId: 'frozen',
  },
  { id: 'frozen', kind: 'stun', durationMs: 1200, modifiers: { speedMult: 0 } },
  {
    id: 'burning', kind: 'burn', durationMs: 3000,
    tick: { everyMs: 1000, amount: 2, damageType: 'magical' },
  },
  ...CURSE_BLESS_STATUSES,
];

export const MAP_PLAYER_ATTACK_RANGE = 1.7;
export const MAP_SLASH_COOLDOWN_MS = 350;

export const MAP_ABILITIES: AbilityDef[] = [
  {
    id: 'slash', attackType: 'melee', damageType: 'physical', baseAmount: 25,
    cooldownMs: MAP_SLASH_COOLDOWN_MS, range: MAP_PLAYER_ATTACK_RANGE + MAP_PLAYER.radius,
    targeting: 'nearestEnemy', animationId: 'slash', autoCast: true,
  },
  ...FIELD_ABILITIES.filter((ability) => ability.id !== 'slash'),
];

export type MapArea = {
  shape: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
} | {
  shape: 'circle';
  x: number;
  y: number;
  radius: number;
};

export interface MapGameplayZoneDef {
  id: string;
  label: string;
  area: MapArea;
  kind: 'status' | 'damage' | 'safe' | 'skill';
  statusId?: string;
  removesStatusIds?: string[];
  damage?: { amount: number; damageType: DamageType; element?: Element };
  applyEveryMs?: number;
  skillId?: string;
}

export interface MapLabelDef {
  id: string;
  text: string;
  pos: Vec2;
  color?: string;
  size?: number;
}

export interface MapContent {
  definition: MapDefinition;
  spawn: Vec2;
  zones: MapGameplayZoneDef[];
  labels: MapLabelDef[];
  obstacles: Obstacle[];
  rangedAutoAttack: boolean;
  debugSummons: boolean;
}

function rect(minX: number, minY: number, maxX: number, maxY: number): MapRect {
  return { minX, minY, maxX, maxY };
}

/**
 * One authored pit cell in the selected test range. The four floor rectangles
 * surround it without overlapping, so the pit is real collision/liquid geometry,
 * not a visual depression. No boss pit is present in this content.
 */
export const MAP_DEFINITION: MapDefinition = {
  id: 'polydungeon_2_5d_test_range',
  bounds: rect(-30, -24, 30, 24),
  cellSize: 1,
  physics: {
    gravity: 20,
    dodgeDistance: 1.25,
    dodgeDurationMs: 200,
    dodgeArcHeight: 0.8,
    coyoteTimeMs: 120,
    dodgeCooldownMs: 2000,
  },
  segments: [
    { id: 'floor_west', rect: rect(-30, -24, 0, 24), elevation: 0 },
    { id: 'floor_east', rect: rect(1, -24, 30, 24), elevation: 0 },
    { id: 'floor_south', rect: rect(0, -24, 1, 0), elevation: 0 },
    { id: 'floor_north', rect: rect(0, 1, 1, 24), elevation: 0 },
    {
      id: 'test_water_pit',
      rect: rect(0, 0, 1, 1),
      elevation: 0,
      kind: 'pit',
      pitDepth: 2,
      liquid: { kind: 'water', depth: 1, damage: 7, damageType: 'magical' },
    },
  ],
};

export const MAP_SPAWN: Vec2 = { x: -25, y: 19 };

export const MAP_ZONES: MapGameplayZoneDef[] = [
  {
    id: 'map_chill', label: 'Chill · stacks freeze at 5', kind: 'status', statusId: 'chilled',
    removesStatusIds: ['burning'], applyEveryMs: 700,
    area: { shape: 'rect', x: -12, y: 14, w: 10, h: 8 },
  },
  {
    id: 'map_burn', label: 'Burn · damage over time', kind: 'status', statusId: 'burning',
    removesStatusIds: ['chilled', 'frozen'], applyEveryMs: 700,
    area: { shape: 'rect', x: 0, y: 14, w: 10, h: 8 },
  },
  {
    id: 'map_damage', label: 'Damage polygon', kind: 'damage', applyEveryMs: 600,
    damage: { amount: 5, damageType: 'physical' },
    area: { shape: 'circle', x: 12, y: 2, radius: 5 },
  },
  {
    id: 'map_safe', label: 'Safe core · damage suppressed', kind: 'safe',
    area: { shape: 'circle', x: 12, y: 2, radius: 2 },
  },
  {
    id: 'map_ember_pad', label: 'EMBER WARD · enter to acquire', kind: 'skill', skillId: 'ember_ward',
    area: { shape: 'rect', x: -22, y: -20, w: 4, h: 3 },
  },
  {
    id: 'map_frost_pad', label: 'FROST BOLT · enter to acquire', kind: 'skill', skillId: 'frost_bolt',
    area: { shape: 'rect', x: -15, y: -20, w: 4, h: 3 },
  },
];

export const MAP_LABELS: MapLabelDef[] = [
  { id: 'map_title', text: '2.5D TEST RANGE', pos: { x: 0, y: -22 }, color: '#fbbf24', size: 1.2 },
  { id: 'map_status_sign', text: 'CHILL · BURN · FROZEN', pos: { x: 0, y: 21 }, color: '#93c5fd', size: 0.8 },
  { id: 'map_pit_sign', text: 'WATER · DAMAGE + SAFE RESPAWN', pos: { x: 0.5, y: -2 }, color: '#67e8f9', size: 0.65 },
  { id: 'map_skill_sign', text: 'SKILL PADS · ENTER TO ACQUIRE', pos: { x: -18, y: -16 }, color: '#fbbf24', size: 0.65 },
];

export const MAP_OBSTACLES: Obstacle[] = [
  { id: 'map_cover_west', minX: -14, minY: -2, maxX: -10, maxY: 2 },
  { id: 'map_cover_south', minX: -1, minY: -9, maxX: 1, maxY: -7 },
];

export const MAP_CONTENT: MapContent = {
  definition: MAP_DEFINITION,
  spawn: MAP_SPAWN,
  zones: MAP_ZONES,
  labels: MAP_LABELS,
  obstacles: MAP_OBSTACLES,
  rangedAutoAttack: true,
  debugSummons: true,
};

export interface MapTeleportTarget {
  label: string;
  x: number;
  y: number;
  arenaId?: 'boss' | 'elite';
}

/** Debug-only direct coordinates; these are not portal triggers. */
export const MAP_TELEPORTS: MapTeleportTarget[] = [
  { label: 'Test range spawn', x: MAP_SPAWN.x, y: MAP_SPAWN.y },
  { label: 'Test chill', x: -12, y: 14 },
  { label: 'Test burn', x: 0, y: 14 },
  { label: 'Test damage/safe', x: 12, y: 2 },
  { label: 'Test ember skill pad', x: -22, y: -20 },
  { label: 'Test frost skill pad', x: -15, y: -20 },
  { label: 'Water pit edge', x: -0.6, y: 0.5 },
  { label: 'Far corner', x: 18, y: 12 },
  { label: 'Boss arena', x: BOSS_ARENA_SPAWN.x, y: BOSS_ARENA_SPAWN.y, arenaId: 'boss' },
  { label: 'Elite arena', x: BOSS_ARENA_SPAWN.x, y: BOSS_ARENA_SPAWN.y, arenaId: 'elite' },
];
