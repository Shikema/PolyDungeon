// game/content/scenes.ts
// The replacement map: a small hub with three portals, a mechanics range, a
// crossfire trial and the restored legacy boss arena. All rules remain in engine/;
// this file is content data only.

import type { AbilityDef, ActorDef, StatusDef } from '../../engine/core/definitions.js';
import { createEnemyAssembly } from '../../engine/core/assembly.js';
import type { SceneCatalog, SceneDef } from '../../engine/core/scene.js';
import { BOSS_ARENA_SPAWN, BOSS_COURT, FIELD_ARENA, bossCourtObstacles } from './field.js';
import { WORLD_BIPED, WORLD_CRAWLER, WORLD_FLYER, WORLD_QUADRUPED } from './skeletons.js';

export const BOSS_SCENE_ID = 'boss';

export const WORLD_PLAYER: ActorDef = {
  id: 'world_hero',
  kind: 'player',
  team: 'player',
  maxHp: 100,
  radius: 0.5,
  speed: 6,
  abilityIds: ['slash'],
};

export const WORLD_DUMMY: ActorDef = {
  id: 'training_dummy',
  kind: 'enemy',
  team: 'enemy',
  maxHp: 60,
  radius: 0.6,
  speed: 0,
};

export const WORLD_GUARD: ActorDef = {
  id: 'trial_guard',
  kind: 'enemy',
  team: 'enemy',
  maxHp: 80,
  radius: 0.7,
  speed: 0,
  // Original primitive geometry and palette for PolyDungeon; no external model/assets.
  assembly: createEnemyAssembly({
    id: 'trial_guard_sentinel',
    parts: [
      {
        id: 'core', shape: 'cylinder', offset: { x: 0, y: 0, z: 0.55 },
        size: { x: 1.05, y: 0.9, z: 1.1 }, color: 0x475569,
      },
      {
        id: 'head', shape: 'sphere', offset: { x: 0, y: 0, z: 1.25 },
        size: { x: 0.62, y: 0.62, z: 0.58 }, color: 0x94a3b8,
      },
      {
        id: 'visor', shape: 'box', offset: { x: 0, y: -0.31, z: 1.28 },
        size: { x: 0.42, y: 0.12, z: 0.16 }, color: 0x22d3ee,
      },
      {
        id: 'shoulder_left', shape: 'box', offset: { x: -0.68, y: 0, z: 0.82 },
        size: { x: 0.38, y: 0.65, z: 0.5 }, color: 0x64748b,
      },
      {
        id: 'shoulder_right', shape: 'box', offset: { x: 0.68, y: 0, z: 0.82 },
        size: { x: 0.38, y: 0.65, z: 0.5 }, color: 0x64748b,
      },
      {
        id: 'crest', shape: 'cone', offset: { x: 0, y: 0.08, z: 1.7 },
        size: { x: 0.25, y: 0.45, z: 0.5 }, color: 0xf59e0b, rotationYDeg: 45,
      },
    ],
  }),
};

export const WORLD_ACTOR_DEFS: ActorDef[] = [
  WORLD_PLAYER,
  WORLD_DUMMY,
  WORLD_GUARD,
  WORLD_BIPED,
  WORLD_QUADRUPED,
  WORLD_FLYER,
  WORLD_CRAWLER,
];

export const WORLD_STATUSES: StatusDef[] = [
  {
    id: 'chilled',
    kind: 'slow',
    durationMs: 2500,
    modifiers: { speedMult: 0.85 },
    perStack: true,
    stunAtStacks: 5,
    freezeStatusId: 'frozen',
  },
  { id: 'frozen', kind: 'stun', durationMs: 1200, modifiers: { speedMult: 0 } },
  {
    id: 'burning',
    kind: 'burn',
    durationMs: 3000,
    tick: { everyMs: 1000, amount: 2, damageType: 'magical' },
  },
];

export const WORLD_PLAYER_ATTACK_RANGE = 1.7;
export const WORLD_SLASH_COOLDOWN_MS = 350;

export const WORLD_ABILITIES: AbilityDef[] = [
  {
    id: 'slash',
    damageType: 'physical',
    baseAmount: 25,
    cooldownMs: WORLD_SLASH_COOLDOWN_MS,
    // Preserve the legacy reach: range + caster radius + target radius.
    range: WORLD_PLAYER_ATTACK_RANGE + WORLD_PLAYER.radius,
    targeting: 'nearestEnemy',
    animationId: 'slash',
    autoCast: true,
  },
];

const hub: SceneDef = {
  id: 'hub',
  label: 'Hub',
  bounds: { minX: -20, minY: -14, maxX: 20, maxY: 14 },
  spawn: { x: 0, y: 8 },
  zones: [
    { id: 'hub_welcome', label: 'Choose a portal', area: { shape: 'rect', x: 0, y: -4, w: 16, h: 4 }, kind: 'info' },
    { id: 'hub_safe', label: 'Safe spawn', area: { shape: 'circle', x: 0, y: 8, radius: 3 }, kind: 'safe' },
  ],
  labels: [
    { id: 'hub_title', text: 'HUB · CHOOSE A PORTAL', pos: { x: 0, y: 12 }, color: '#fbbf24', size: 1.2 },
    { id: 'hub_training_sign', text: 'TRAINING', pos: { x: -10, y: -4 }, color: '#93c5fd', size: 0.9 },
    { id: 'hub_trial_sign', text: 'CROSSFIRE', pos: { x: 10, y: -4 }, color: '#93c5fd', size: 0.9 },
    { id: 'hub_boss_sign', text: 'BOSS ARENA', pos: { x: 0, y: -4 }, color: '#c4b5fd', size: 0.9 },
  ],
  portals: [
    {
      id: 'hub_to_training',
      label: 'Training range',
      area: { shape: 'rect', x: -10, y: 0, w: 4, h: 4 },
      toSceneId: 'training',
      spawn: { x: -17, y: 10 },
    },
    {
      id: 'hub_to_trial',
      label: 'Crossfire trial',
      area: { shape: 'rect', x: 10, y: 0, w: 4, h: 4 },
      toSceneId: 'trial',
      spawn: { x: -17, y: 0 },
    },
    {
      id: 'hub_to_boss',
      label: 'Boss arena',
      area: { shape: 'rect', x: 0, y: 0, w: 4, h: 4 },
      toSceneId: BOSS_SCENE_ID,
      spawn: { ...BOSS_ARENA_SPAWN },
    },
  ],
};

const training: SceneDef = {
  id: 'training',
  label: 'Training range',
  bounds: { minX: -22, minY: -15, maxX: 22, maxY: 15 },
  spawn: { x: -17, y: 10 },
  zones: [
    {
      id: 'training_chill',
      label: 'Chill · stacks freeze at 5',
      area: { shape: 'rect', x: -7, y: -6, w: 12, h: 8 },
      kind: 'status',
      statusId: 'chilled',
      removesStatusIds: ['burning'],
      applyEveryMs: 700,
    },
    {
      id: 'training_burn',
      label: 'Burn · damage over time',
      area: { shape: 'rect', x: 7, y: -6, w: 12, h: 8 },
      kind: 'status',
      statusId: 'burning',
      removesStatusIds: ['chilled', 'frozen'],
      applyEveryMs: 700,
    },
    { id: 'training_dummies', label: 'Dummy range · auto-attack', area: { shape: 'rect', x: 0, y: 7, w: 20, h: 8 }, kind: 'info' },
    { id: 'training_safe', label: 'Safe practice island', area: { shape: 'circle', x: 0, y: 7, radius: 3 }, kind: 'safe' },
  ],
  labels: [
    { id: 'training_title', text: 'TRAINING RANGE', pos: { x: 0, y: -13 }, color: '#fbbf24', size: 1.2 },
    { id: 'training_range_sign', text: 'DUMMY RANGE · AUTO-ATTACK', pos: { x: 0, y: 11 }, color: '#94a3b8', size: 0.8 },
    { id: 'training_cover_sign', text: 'COVER', pos: { x: -4, y: 1 }, color: '#94a3b8', size: 0.7 },
  ],
  portals: [
    {
      id: 'training_to_hub',
      label: 'Back to hub',
      area: { shape: 'rect', x: -17, y: 10, w: 4, h: 4 },
      toSceneId: 'hub',
      spawn: { x: -10, y: 5 },
    },
  ],
  obstacles: [
    { id: 'training_cover_west', minX: -2, minY: -1, maxX: -1, maxY: 3 },
    { id: 'training_cover_east', minX: 1, minY: -1, maxX: 2, maxY: 3 },
  ],
  actors: [
    { id: 'training_dummy_0', defId: 'training_dummy', pos: { x: -6, y: 7 } },
    { id: 'training_dummy_1', defId: 'training_dummy', pos: { x: 0, y: 7 } },
    { id: 'training_dummy_2', defId: 'training_dummy', pos: { x: 6, y: 7 } },
  ],
};

const trial: SceneDef = {
  id: 'trial',
  label: 'Crossfire trial',
  bounds: { minX: -22, minY: -15, maxX: 22, maxY: 15 },
  spawn: { x: -17, y: 0 },
  zones: [
    {
      id: 'trial_danger',
      label: 'Crossfire · leave the red zone',
      area: { shape: 'circle', x: 4, y: 0, radius: 7 },
      kind: 'damage',
      damage: { amount: 5, damageType: 'physical' },
      applyEveryMs: 600,
    },
    { id: 'trial_safe', label: 'Safe core · damage suppressed', area: { shape: 'circle', x: 4, y: 0, radius: 2.5 }, kind: 'safe' },
  ],
  labels: [
    { id: 'trial_title', text: 'CROSSFIRE TRIAL', pos: { x: 0, y: -13 }, color: '#fbbf24', size: 1.2 },
    { id: 'trial_warning_sign', text: 'RED = DAMAGE · GREEN = SAFE', pos: { x: 4, y: 10 }, color: '#fca5a5', size: 0.8 },
  ],
  portals: [
    {
      id: 'trial_to_hub',
      label: 'Back to hub',
      area: { shape: 'rect', x: -17, y: 0, w: 4, h: 4 },
      toSceneId: 'hub',
      spawn: { x: 10, y: 5 },
    },
  ],
  obstacles: [{ id: 'trial_cover', minX: -5, minY: -5, maxX: -4, maxY: 5 }],
  actors: [
    // Keep placement IDs stable for saves and existing scene tests.
    { id: 'trial_guard_0', defId: 'trial_guard', pos: { x: 12, y: -6 } },
    { id: 'trial_guard_1', defId: 'trial_quadruped', pos: { x: 12, y: 6 } },
    { id: 'trial_guard_2', defId: 'trial_biped', pos: { x: 0, y: -9 } },
  ],
};

const boss: SceneDef = {
  id: BOSS_SCENE_ID,
  label: 'Legacy boss arena',
  bounds: { ...FIELD_ARENA },
  spawn: { ...BOSS_ARENA_SPAWN },
  // The boss and its summons are created by the legacy FieldSession adapter in
  // game/world.ts; keeping them out of generic scene placements avoids duplicate actors.
  zones: [],
  labels: [
    { id: 'boss_title', text: 'LEGACY BOSS ARENA', pos: { x: 14, y: -5 }, color: '#fbbf24', size: 1.3 },
    { id: 'boss_court_sign', text: 'BOSS COURT · STEP INSIDE TO ARM', pos: { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y - BOSS_COURT.h / 2 - 2 }, color: '#fbbf24', size: 1.1 },
    { id: 'boss_mechanics_sign', text: 'FULL PHASES · TELEGRAPHS · SUMMONS', pos: { x: 24, y: 5 }, color: '#93c5fd', size: 0.8 },
  ],
  portals: [
    {
      id: 'boss_to_hub',
      label: 'Back to hub',
      area: { shape: 'rect', x: BOSS_ARENA_SPAWN.x, y: BOSS_ARENA_SPAWN.y, w: 4, h: 4 },
      toSceneId: 'hub',
      spawn: { x: 0, y: -5 },
    },
  ],
  obstacles: bossCourtObstacles(),
};

export const WORLD_SCENE_CATALOG: SceneCatalog = {
  initialSceneId: 'hub',
  scenes: [hub, training, trial, boss],
};
