// game/content/map.ts
// Directly authored replacement map content. There is deliberately no SceneCatalog,
// portal, or SceneDef conversion here. Gameplay zones are functional test triggers;
// presentation labels describe only those triggers and the real terrain.

import type { Vec2 } from '../../engine/core/math.js';
import type { MapDefinition, MapRect, MapSegmentDef } from '../../engine/core/map.js';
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
import { CURSE_BLESS_STATUSES, Q8_STATUSES } from './statuses.js';
import { basicAi } from './ai.js';
import { HERO_BASIC_ABILITY_IDS } from './hero-basic-abilities.js';

export const MAP_PLAYER: ActorDef = {
  id: 'world_hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 6,
  abilityIds: ['slash', 'arc_bolt', ...HERO_BASIC_ABILITY_IDS],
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

// Map-only reaction metadata keeps the legacy field's shared status definitions
// unchanged. Every referenced status is registered in the map definition set.
const MAP_CURSE_BLESS_STATUSES: StatusDef[] = CURSE_BLESS_STATUSES.map((status) => {
  if (status.id === 'cursed') {
    return {
      ...status,
      reactions: [
        {
          withStatusId: 'vulnerable', removeStatusIds: ['cursed'], applyStatusIds: ['vulnerable'],
          damage: { amount: 5, damageType: 'cursed', element: 'void' },
          sameSubclassOnly: true, differentSourceOnly: true,
        },
        {
          withStatusId: 'taunted', removeStatusIds: ['cursed', 'taunted'], applyStatusIds: ['vulnerable'],
          damage: { amount: 5, damageType: 'cursed', element: 'void' },
          sameSubclassOnly: true, differentSourceOnly: true,
        },
        {
          withStatusId: 'burning', removeStatusIds: ['cursed'], applyStatusIds: ['vulnerable'],
          damage: { amount: 5, damageType: 'cursed', element: 'void' },
          sameSubclassOnly: true, differentSourceOnly: true,
        },
        {
          withStatusId: 'rooted', removeStatusIds: ['cursed'], applyStatusIds: ['vulnerable'],
          damage: { amount: 5, damageType: 'cursed', element: 'void' },
          sameSubclassOnly: true, differentSourceOnly: true,
        },
      ],
    };
  }
  if (status.id === 'blessed') {
    return {
      ...status,
      reactions: [{
        withStatusId: 'smoke_veil', removeStatusIds: ['smoke_veil'], applyStatusIds: ['haste'],
        sameSubclassOnly: true, differentSourceOnly: true,
      }],
    };
  }
  return status;
});

export const MAP_COMBAT_STATUSES: StatusDef[] = [
  {
    id: 'chilled', kind: 'slow', durationMs: 2500,
    modifiers: { speedMult: 0.85 }, perStack: true, stunAtStacks: 5, freezeStatusId: 'frozen',
  },
  {
    id: 'frozen', kind: 'stun', durationMs: 1200, modifiers: { speedMult: 0 },
    reactions: [{
      withStatusId: 'taunted', removeStatusIds: ['taunted'], applyStatusIds: ['vulnerable'],
      damage: { amount: 4, damageType: 'magical' }, sameSubclassOnly: true, differentSourceOnly: true,
    }],
  },
  {
    id: 'burning', kind: 'burn', durationMs: 3000, maxStacks: 5,
    tick: { everyMs: 1000, amount: 2, damageType: 'magical' },
    // Steam combo: two different Four Elements mobs consume ice + fire into a
    // bounded curse hit. It is an active ability interaction, not a kit passive.
    reactions: [
      {
        withStatusId: 'chilled',
        removeStatusIds: ['burning', 'chilled'],
        applyStatusIds: ['cursed'],
        damage: { amount: 6, damageType: 'magical', element: 'fire' },
        sameSubclassOnly: true,
        differentSourceOnly: true,
      },
      {
        withStatusId: 'cursed', removeStatusIds: ['cursed'], applyStatusIds: ['vulnerable'],
        damage: { amount: 5, damageType: 'magical', element: 'fire' },
        sameSubclassOnly: true, differentSourceOnly: true,
      },
      {
        withStatusId: 'rooted', removeStatusIds: ['rooted'], applyStatusIds: ['vulnerable'],
        damage: { amount: 5, damageType: 'magical', element: 'fire' },
        sameSubclassOnly: true, differentSourceOnly: true,
      },
    ],
  },
  ...MAP_CURSE_BLESS_STATUSES,
  ...Q8_STATUSES,
];

/** Legacy map/field balance surface remains byte-for-byte compatible. Enemy
 * reactions live in MAP_COMBAT_STATUSES, registered only by the map session. */
export const MAP_STATUSES: StatusDef[] = [
  {
    id: 'chilled', kind: 'slow', durationMs: 2500,
    modifiers: { speedMult: 0.85 }, perStack: true, stunAtStacks: 5, freezeStatusId: 'frozen',
  },
  { id: 'frozen', kind: 'stun', durationMs: 1200, modifiers: { speedMult: 0 } },
  {
    id: 'burning', kind: 'burn', durationMs: 3000, maxStacks: 5,
    tick: { everyMs: 1000, amount: 2, damageType: 'magical' },
  },
  ...CURSE_BLESS_STATUSES,
  ...Q8_STATUSES,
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
  /** Scene-local definitions registered only for this content (for example room NPCs). */
  actorDefs?: ActorDef[];
}

function rect(minX: number, minY: number, maxX: number, maxY: number): MapRect {
  return { minX, minY, maxX, maxY };
}

export const MAP_CHUNK_SIZE = 8;
export const MAP_CELLS_PER_CHUNK = 4;
export const MAP_CELL_SIZE = MAP_CHUNK_SIZE / MAP_CELLS_PER_CHUNK;
export const MAP_CHUNK_COLS = 20;
export const MAP_CHUNK_ROWS = 20;
export const RUN_ROOM_CHUNK_COLS = 9;
export const RUN_ROOM_CHUNK_ROWS = 9;
/** Run rooms are half the previous run-room layout's linear dimensions, not just its view. */
export const RUN_ROOM_SCALE = 0.5;
export const RUN_ROOM_CHUNK_SIZE = MAP_CHUNK_SIZE * RUN_ROOM_SCALE;
export const RUN_ROOM_CELL_SIZE = MAP_CELL_SIZE * RUN_ROOM_SCALE;

interface ChunkMapLayout {
  cols?: number;
  rows?: number;
  minX?: number;
  minY?: number;
  id?: string;
  chunkSize?: number;
  cellSize?: number;
  waterChunk?: { cx: number; cy: number; cellX: number; cellY: number };
}

/**
 * Build a chunk grid whose chunks own 4×4 independent MapRuntime segments. The
 * canonical test range stays 20×20; run rooms use the compact layout below.
 */
function makeChunkMapDefinition(includeWaterPit = true, layout: ChunkMapLayout = {}): MapDefinition {
  const cols = layout.cols ?? MAP_CHUNK_COLS;
  const rows = layout.rows ?? MAP_CHUNK_ROWS;
  const minX = layout.minX ?? -80;
  const minY = layout.minY ?? -80;
  const chunkSize = layout.chunkSize ?? MAP_CHUNK_SIZE;
  const cellSize = layout.cellSize ?? chunkSize / MAP_CELLS_PER_CHUNK;
  const waterChunk = layout.waterChunk ?? { cx: 10, cy: 10, cellX: 0, cellY: 0 };
  const segments: MapSegmentDef[] = [];
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      for (let cellY = 0; cellY < MAP_CELLS_PER_CHUNK; cellY++) {
        for (let cellX = 0; cellX < MAP_CELLS_PER_CHUNK; cellX++) {
          const x = minX + cx * chunkSize + cellX * cellSize;
          const y = minY + cy * chunkSize + cellY * cellSize;
          const water = includeWaterPit && cx === waterChunk.cx && cy === waterChunk.cy
            && cellX === waterChunk.cellX && cellY === waterChunk.cellY;
          segments.push({
            id: water ? 'test_water_pit' : `cell_${cx}_${cy}_${cellX}_${cellY}`,
            rect: rect(x, y, x + cellSize, y + cellSize),
            elevation: 0,
            ...(water ? {
              kind: 'pit' as const,
              pitDepth: 2,
              liquid: { kind: 'water', depth: 1, damage: 7, damageType: 'magical' as const },
            } : {}),
          });
        }
      }
    }
  }
  return {
    id: layout.id ?? 'polydungeon_2_5d_chunks',
    bounds: rect(minX, minY, minX + cols * chunkSize, minY + rows * chunkSize),
    cellSize,
    chunkSize,
    cellsPerChunk: MAP_CELLS_PER_CHUNK,
    physics: {
      gravity: 20,
      dodgeDistance: 2.5,
      dodgeDurationMs: 200,
      dodgeArcHeight: 0.8,
      coyoteTimeMs: 120,
      dodgeCooldownMs: 2000,
    },
    segments,
  };
}

export const MAP_DEFINITION: MapDefinition = makeChunkMapDefinition();

// Nine chunks per edge keep encounters and doors close without changing the
// canonical test-range grid. Run-room geometry is half the previous 72×72 room:
// 9 chunks of 4 units and 4 cells of 1 unit per chunk.
const RUN_ROOM_LAYOUT: ChunkMapLayout = {
  cols: RUN_ROOM_CHUNK_COLS,
  rows: RUN_ROOM_CHUNK_ROWS,
  minX: -(RUN_ROOM_CHUNK_COLS * RUN_ROOM_CHUNK_SIZE) / 2,
  minY: -(RUN_ROOM_CHUNK_ROWS * RUN_ROOM_CHUNK_SIZE) / 2,
  chunkSize: RUN_ROOM_CHUNK_SIZE,
  cellSize: RUN_ROOM_CELL_SIZE,
  waterChunk: { cx: 4, cy: 4, cellX: 2, cellY: 2 },
};

export const RUN_ROOM_MAP_DEFINITION: MapDefinition = makeChunkMapDefinition(true, {
  ...RUN_ROOM_LAYOUT,
  id: 'polydungeon_run_room_chunks',
});

/** Seeded rooms use the compact grid without the test range's authored pit. */
export const SEEDED_ROOM_MAP_DEFINITION: MapDefinition = makeChunkMapDefinition(false, {
  ...RUN_ROOM_LAYOUT,
  id: 'polydungeon_seeded_room_chunks',
});

/** Cell-centred, clear of the authored pit and the southern cover obstacle. */
export const RUN_ROOM_SPAWN: Vec2 = { x: 1 * RUN_ROOM_SCALE, y: -5 * RUN_ROOM_SCALE };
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
  { id: 'map_title', text: '2.5D CHUNK MAP', pos: { x: 0, y: -22 }, color: '#fbbf24', size: 1.2 },
  { id: 'map_status_sign', text: 'CHILL · BURN · FROZEN', pos: { x: 0, y: 21 }, color: '#93c5fd', size: 0.8 },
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

/** Debug targets for the half-size run room; the canonical test range stays unchanged. */
export function getRunRoomTeleports(): MapTeleportTarget[] {
  return MAP_TELEPORTS.map((target) => {
    if (target.arenaId) return { ...target };
    if (target.label === 'Test range spawn') {
      return { ...target, x: RUN_ROOM_SPAWN.x, y: RUN_ROOM_SPAWN.y };
    }
    if (target.label === 'Water pit edge') {
      // Keep the player's body clear of the 1×1 pit, not merely its centre.
      return { ...target, x: -0.75, y: 0.5 };
    }
    return { ...target, x: target.x * RUN_ROOM_SCALE, y: target.y * RUN_ROOM_SCALE };
  });
}
