// game/content/scenes.ts
// The replacement map: a small hub with five portals, a mechanics range, a
// crossfire trial, a separate manual test range, the legacy boss arena and Q10 elite arena.
// All rules remain in engine/;
// this file is content data only.

import type { AbilityDef, ActorDef, StatusDef } from '../../engine/core/definitions.js';
import { createEnemyAssembly } from '../../engine/core/assembly.js';
import type { SceneCatalog, SceneDef } from '../../engine/core/scene.js';
import {
  BOSS_ARENA_SPAWN,
  BOSS_COURT,
  FIELD_ARENA,
  FIELD_ABILITIES,
  FIELD_BOSS,
  FIELD_DUMMY,
  FIELD_PATTERNS,
  FIELD_PROJECTILES,
  FIELD_SUMMONS,
  bossCourtObstacles,
} from './field.js';
import { WORLD_BIPED, WORLD_CRAWLER, WORLD_FLYER, WORLD_QUADRUPED } from './skeletons.js';
import { CURSE_BLESS_STATUSES } from './statuses.js';
import { basicAi } from './ai.js';

export { WORLD_BASIC_PATTERN_IDS } from './ai.js';

export const BOSS_SCENE_ID = 'boss';
export const ELITE_SCENE_ID = 'elite';
export const MANUAL_SCENE_ID = 'manual';

export const WORLD_PLAYER: ActorDef = {
  id: 'world_hero',
  kind: 'player',
  team: 'player',
  maxHp: 100,
  radius: 0.5,
  speed: 6,
  abilityIds: ['slash', 'arc_bolt'],
};

export const WORLD_DUMMY: ActorDef = {
  id: 'training_dummy',
  kind: 'enemy',
  team: 'enemy',
  maxHp: 60,
  radius: 0.6,
  speed: 1.8,
  ai: basicAi(),
};

export const WORLD_GUARD: ActorDef = {
  id: 'trial_guard',
  kind: 'enemy',
  team: 'enemy',
  maxHp: 80,
  radius: 0.7,
  speed: 2.4,
  ai: basicAi(),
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

/** World-only wrapper: the legacy field dummy remains definition-identical. */
export const WORLD_LEGACY_DUMMY: ActorDef = { ...FIELD_DUMMY, ai: basicAi() };

/** Debug boss entity uses the real full profile and the authored recursive chains. */
export const WORLD_WARDEN: ActorDef = {
  ...FIELD_BOSS,
  ai: { profile: 'full', patternIds: FIELD_PATTERNS.map((pattern) => pattern.id) },
};

export const WORLD_ACTOR_DEFS: ActorDef[] = [
  WORLD_PLAYER,
  WORLD_DUMMY,
  WORLD_LEGACY_DUMMY,
  WORLD_GUARD,
  WORLD_BIPED,
  WORLD_QUADRUPED,
  WORLD_FLYER,
  WORLD_CRAWLER,
  // Reuse the existing boss and summon entities through the manual debug buttons.
  // The legacy boss scene still uses its own FieldSession definitions/controller.
  WORLD_WARDEN,
  ...FIELD_SUMMONS,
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
  ...CURSE_BLESS_STATUSES,
];

export const WORLD_PLAYER_ATTACK_RANGE = 1.7;
export const WORLD_SLASH_COOLDOWN_MS = 350;

export const WORLD_ABILITIES: AbilityDef[] = [
  {
    id: 'slash',
    attackType: 'melee',
    damageType: 'physical',
    baseAmount: 25,
    cooldownMs: WORLD_SLASH_COOLDOWN_MS,
    // Preserve the legacy reach: range + caster radius + target radius.
    range: WORLD_PLAYER_ATTACK_RANGE + WORLD_PLAYER.radius,
    targeting: 'nearestEnemy',
    animationId: 'slash',
    autoCast: true,
  },
  // The manual range reuses the existing summon behaviors. Keep the world slash
  // definition authoritative and register the other legacy ability ids once.
  ...FIELD_ABILITIES.filter((ability) => ability.id !== 'slash'),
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
    { id: 'hub_manual_sign', text: 'MANUAL TEST', pos: { x: 0, y: -12 }, color: '#fbbf24', size: 0.9 },
    { id: 'hub_elite_sign', text: 'ELITE ARENA · NO BOSS PHASES', pos: { x: 10, y: -12 }, color: '#fbbf24', size: 0.75 },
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
    {
      id: 'hub_to_manual',
      label: 'Manual test range',
      area: { shape: 'rect', x: 0, y: -8, w: 4, h: 4 },
      toSceneId: MANUAL_SCENE_ID,
      spawn: { x: -25, y: 19 },
    },
    {
      id: 'hub_to_elite',
      label: 'Elite arena · no boss phases',
      area: { shape: 'rect', x: 10, y: -8, w: 4, h: 4 },
      toSceneId: ELITE_SCENE_ID,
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
    { id: 'training_dummies', label: 'Status practice · enemies via debug', area: { shape: 'rect', x: 0, y: 7, w: 20, h: 8 }, kind: 'info' },
    { id: 'training_safe', label: 'Safe practice island', area: { shape: 'circle', x: 0, y: 7, radius: 3 }, kind: 'safe' },
  ],
  labels: [
    { id: 'training_title', text: 'TRAINING RANGE', pos: { x: 0, y: -13 }, color: '#fbbf24', size: 1.2 },
    { id: 'training_range_sign', text: 'STATUS PRACTICE · DEBUG ENEMIES IN MANUAL', pos: { x: 0, y: 11 }, color: '#94a3b8', size: 0.8 },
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
  // Ordinary enemies are intentionally not placed here. Use the manual range's
  // debug summon buttons when pattern-AI testing is needed.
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
  // The crossfire trial is an environmental mechanics scene, not an enemy spawn.
  // Ordinary enemies are available only through manual debug summoning.
};

const manual: SceneDef = {
  id: MANUAL_SCENE_ID,
  label: 'Manual test range',
  // Automatic ranged vertical slice lives here, next to debug-only enemies.
  rangedAutoAttack: true,
  bounds: { minX: -30, minY: -24, maxX: 30, maxY: 24 },
  spawn: { x: -25, y: 19 },
  zones: [
    {
      id: 'manual_chill',
      label: 'Chill · stacks freeze at 5',
      area: { shape: 'rect', x: -12, y: 14, w: 10, h: 8 },
      kind: 'status',
      statusId: 'chilled',
      removesStatusIds: ['burning'],
      applyEveryMs: 700,
    },
    {
      id: 'manual_burn',
      label: 'Burn · damage over time',
      area: { shape: 'rect', x: 0, y: 14, w: 10, h: 8 },
      kind: 'status',
      statusId: 'burning',
      removesStatusIds: ['chilled', 'frozen'],
      applyEveryMs: 700,
    },
    {
      id: 'manual_damage',
      label: 'Damage polygon',
      area: { shape: 'circle', x: 12, y: 2, radius: 5 },
      kind: 'damage',
      damage: { amount: 5, damageType: 'physical' },
      applyEveryMs: 600,
    },
    {
      id: 'manual_safe',
      label: 'Safe core · damage suppressed',
      area: { shape: 'circle', x: 12, y: 2, radius: 2 },
      kind: 'safe',
    },
    { id: 'manual_practice_safe', label: 'Safe practice island', area: { shape: 'circle', x: -23, y: 10, radius: 3 }, kind: 'safe' },
    { id: 'manual_dummies', label: 'Debug AI roster · summon enemies', area: { shape: 'rect', x: 0, y: 2, w: 16, h: 12 }, kind: 'info' },
    { id: 'manual_summons', label: 'Debug summon pad · existing summons', area: { shape: 'rect', x: -18, y: -10, w: 16, h: 10 }, kind: 'info' },
    { id: 'manual_ember_pad', label: 'EMBER WARD · auto acquire/reacquire', area: { shape: 'rect', x: -22, y: -20, w: 4, h: 3 }, kind: 'skill', skillId: 'ember_ward' },
    { id: 'manual_frost_pad', label: 'FROST BOLT · auto acquire/reacquire', area: { shape: 'rect', x: -15, y: -20, w: 4, h: 3 }, kind: 'skill', skillId: 'frost_bolt' },
    { id: 'manual_boss_entity', label: 'Debug boss · full pattern AI', area: { shape: 'circle', x: 22, y: -10, radius: 5 }, kind: 'info' },
  ],
  labels: [
    { id: 'manual_title', text: 'MANUAL TEST RANGE', pos: { x: 0, y: -22 }, color: '#fbbf24', size: 1.2 },
    { id: 'manual_status_sign', text: 'CHILL · BURN · FROZEN', pos: { x: 0, y: 21 }, color: '#93c5fd', size: 0.8 },
    { id: 'manual_roster_sign', text: 'DEBUG AI · SUMMON FROM MENU', pos: { x: 0, y: -5 }, color: '#94a3b8', size: 0.7 },
    { id: 'manual_summon_sign', text: 'DEBUG SUMMONS', pos: { x: -18, y: -17 }, color: '#fbbf24', size: 0.8 },
    { id: 'manual_boss_sign', text: 'DEBUG BOSS · RECURSIVE CHAINS', pos: { x: 22, y: -17 }, color: '#c4b5fd', size: 0.65 },
    { id: 'manual_cover_sign', text: 'COVER', pos: { x: -12, y: 5 }, color: '#94a3b8', size: 0.7 },
    { id: 'manual_deformation_sign', text: 'DEFORMATION BAY · TEMP WALL TTL', pos: { x: -20, y: 6 }, color: '#fbbf24', size: 0.65 },
    { id: 'manual_skill_sign', text: 'SKILL PADS · STEP IN TO ACQUIRE', pos: { x: -18, y: -16 }, color: '#fbbf24', size: 0.65 },
  ],
  portals: [
    {
      id: 'manual_to_hub',
      label: 'Back to hub',
      area: { shape: 'rect', x: -25, y: 19, w: 4, h: 4 },
      toSceneId: 'hub',
      spawn: { x: 0, y: -5 },
    },
  ],
  obstacles: [
    { id: 'manual_cover_west', minX: -14, minY: -2, maxX: -10, maxY: 2 },
    { id: 'manual_cover_south', minX: -1, minY: -9, maxX: 1, maxY: -7 },
  ],
  // Empty by design: the debug menu is the only source of ordinary enemies and
  // the manual warden. Each summoned actor receives its own live AI controller.
};

const boss: SceneDef = {
  id: BOSS_SCENE_ID,
  label: 'Legacy boss arena',
  bounds: { ...FIELD_ARENA },
  spawn: { ...BOSS_ARENA_SPAWN },
  // The boss and its summons are created by the legacy FieldSession adapter in
  // game/world.ts; keeping them out of generic scene placements avoids duplicate actors.
  zones: [],
  // Visual-only floor depressions. They are intentionally not obstacles or damage
  // zones: actors can walk over them and existing court collision/LOS stay unchanged.
  pits: [
    { id: 'boss_pit_north', area: { shape: 'rect', x: BOSS_COURT.center.x, y: -8.5, w: 6, h: 2.4 }, depth: 0.8 },
    { id: 'boss_pit_south', area: { shape: 'rect', x: BOSS_COURT.center.x, y: 8.5, w: 6, h: 2.4 }, depth: 0.8 },
  ],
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

const elite: SceneDef = {
  id: ELITE_SCENE_ID,
  label: 'Elite arena',
  bounds: { ...FIELD_ARENA },
  spawn: { ...BOSS_ARENA_SPAWN },
  // The field adapter creates the phase-less elite and its controller. As in the
  // boss scene, generic placements would duplicate those actors.
  zones: [],
  labels: [
    { id: 'elite_title', text: 'ELITE ARENA · NO BOSS PHASES', pos: { x: 14, y: -5 }, color: '#fbbf24', size: 1.2 },
    { id: 'elite_court_sign', text: 'STEP INSIDE TO ARM · SAME TELEGRAPHS', pos: { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y - BOSS_COURT.h / 2 - 2 }, color: '#fbbf24', size: 1.0 },
    { id: 'elite_mechanics_sign', text: 'FULL PATTERN CATALOG · FIXED ELITE', pos: { x: 24, y: 5 }, color: '#93c5fd', size: 0.8 },
  ],
  portals: [
    {
      id: 'elite_to_hub',
      label: 'Back to hub',
      area: { shape: 'rect', x: BOSS_ARENA_SPAWN.x, y: BOSS_ARENA_SPAWN.y, w: 4, h: 4 },
      toSceneId: 'hub',
      spawn: { x: 10, y: -5 },
    },
  ],
  obstacles: bossCourtObstacles(),
};

export const WORLD_SCENE_CATALOG: SceneCatalog = {
  initialSceneId: 'hub',
  scenes: [hub, training, trial, manual, boss, elite],
};
