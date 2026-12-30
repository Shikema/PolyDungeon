// game/content/scenes.ts
// The replacement map: a small hub with two portals, a mechanics range and a
// crossfire trial. All rules remain in engine/; this file is content data only.

import type { AbilityDef, ActorDef, StatusDef } from '../../engine/core/definitions.js';
import type { SceneCatalog, SceneDef } from '../../engine/core/scene.js';

export const WORLD_PLAYER: ActorDef = {
  id: 'world_hero',
  kind: 'player',
  team: 'player',
  maxHp: 100,
  radius: 0.5,
  speed: 6,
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
};

export const WORLD_ACTOR_DEFS: ActorDef[] = [WORLD_PLAYER, WORLD_DUMMY, WORLD_GUARD];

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

export const WORLD_ABILITIES: AbilityDef[] = [
  { id: 'slash', damageType: 'physical', baseAmount: 25, cooldownMs: 350 },
];

export const WORLD_PLAYER_ATTACK_RANGE = 1.7;
export const WORLD_SLASH_COOLDOWN_MS = 350;

const hub: SceneDef = {
  id: 'hub',
  label: 'Hub',
  bounds: { minX: -20, minY: -14, maxX: 20, maxY: 14 },
  spawn: { x: 0, y: 8 },
  zones: [
    { id: 'hub_welcome', label: 'Choose a blue portal', area: { shape: 'rect', x: 0, y: -7, w: 16, h: 4 }, kind: 'info' },
    { id: 'hub_safe', label: 'Safe spawn', area: { shape: 'circle', x: 0, y: 8, radius: 3 }, kind: 'safe' },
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
      applyEveryMs: 700,
    },
    {
      id: 'training_burn',
      label: 'Burn · damage over time',
      area: { shape: 'rect', x: 7, y: -6, w: 12, h: 8 },
      kind: 'status',
      statusId: 'burning',
      applyEveryMs: 700,
    },
    { id: 'training_dummies', label: 'Dummy range · auto-attack', area: { shape: 'rect', x: 0, y: 7, w: 20, h: 8 }, kind: 'info' },
    { id: 'training_safe', label: 'Safe practice island', area: { shape: 'circle', x: 0, y: 7, radius: 3 }, kind: 'safe' },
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
    { id: 'trial_guard_0', defId: 'trial_guard', pos: { x: 12, y: -6 } },
    { id: 'trial_guard_1', defId: 'trial_guard', pos: { x: 12, y: 6 } },
    { id: 'trial_guard_2', defId: 'trial_guard', pos: { x: 0, y: -9 } },
  ],
};

export const WORLD_SCENE_CATALOG: SceneCatalog = {
  initialSceneId: 'hub',
  scenes: [hub, training, trial],
};
