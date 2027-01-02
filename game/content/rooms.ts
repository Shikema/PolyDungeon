// Authored room presets and deterministic room-instance layout data.
// The presets reuse canonical actors, AI, combat definitions and chunk physics on
// the compact run grid; they do not introduce a second gameplay engine.

import type { Vec2 } from '../../engine/core/math.js';
import type { MapRect } from '../../engine/core/map.js';
import type { RNG } from '../../engine/core/rng.js';
import type { RunDoor, RunDoorDirection } from '../run-state.js';
import { ROOM_ACTOR_DEFS } from './room-defs.js';
import {
  SUBCLASS_UNLOCK_REQUIREMENTS,
  type SubclassUnlockRequirement,
} from './subclass-unlocks.js';
import {
  MAP_CONTENT,
  MAP_LABELS,
  MAP_OBSTACLES,
  MAP_ZONES,
  RUN_ROOM_MAP_DEFINITION,
  RUN_ROOM_SCALE,
  RUN_ROOM_SPAWN,
  SEEDED_ROOM_MAP_DEFINITION,
  type MapArea,
  type MapContent,
  type MapGameplayZoneDef,
  type MapLabelDef,
} from './map.js';

export type RoomPresetKind = 'tutorial' | 'mob' | 'merchant' | 'boss' | 'elite' | 'combined';

export interface RoomPreset {
  id: string;
  kind: RoomPresetKind;
  title: string;
  description: string;
}

export const ROOM_PRESETS: readonly RoomPreset[] = [
  { id: 'tutorial', kind: 'tutorial', title: 'TUTORIAL', description: '1–3 stationary dummy types and four doors' },
  { id: 'mob', kind: 'mob', title: 'MOB ARENA', description: 'A seeded mixed ordinary-enemy encounter' },
  { id: 'merchant', kind: 'merchant', title: 'MERCHANT', description: 'A neutral authored merchant NPC' },
  { id: 'boss', kind: 'boss', title: 'BOSS ARENA', description: 'The canonical full-pattern warden' },
  { id: 'elite', kind: 'elite', title: 'ELITE ARENA', description: 'A phase-less full-profile elite' },
  { id: 'combined', kind: 'combined', title: 'COMBINED ARENA', description: 'Merchant, mob and boss/elite content together' },
];

export const TUTORIAL_PRESET = ROOM_PRESETS[0];

export function roomPresetById(id: string): RoomPreset {
  const preset = ROOM_PRESETS.find((candidate) => candidate.id === id);
  if (!preset) throw new Error(`unknown room preset '${id}'`);
  return preset;
}

export const SEQUENTIAL_ROOM_KINDS = ['mob', 'merchant', 'boss', 'elite'] as const;
export type SequentialRoomKind = (typeof SEQUENTIAL_ROOM_KINDS)[number];
export const RANDOM_ROOM_KINDS = ['mob', 'merchant', 'boss', 'elite', 'combined'] as const;
export type RandomRoomKind = (typeof RANDOM_ROOM_KINDS)[number];

/** Allowed immediate successors for the four sequential release room roles. */
const NEXT_SEQUENTIAL_ROOM_KINDS: Readonly<Record<SequentialRoomKind, readonly SequentialRoomKind[]>> = {
  boss: ['mob', 'elite', 'merchant'],
  merchant: ['mob', 'elite', 'boss'],
  mob: ['mob', 'elite', 'boss', 'merchant'],
  elite: ['mob', 'elite', 'boss', 'merchant'],
};

/**
 * Whether a room can immediately follow another room in a random run.
 * The four sequential roles use the requested matrix. Combined is a special
 * random room: it may follow any non-combined room and may lead to any of the
 * four sequential roles, but two combined rooms cannot be consecutive.
 * Tutorial is the initial room and is never a randomly selected successor.
 */
export function isRoomTransitionAllowed(current: RoomPresetKind, next: RoomPresetKind): boolean {
  if (next === 'tutorial') return false;
  if (current === 'tutorial') return RANDOM_ROOM_KINDS.includes(next as RandomRoomKind);
  if (current === 'combined') return next !== 'combined';
  if (next === 'combined') return true;
  const allowed = current === 'boss' || current === 'merchant'
    ? NEXT_SEQUENTIAL_ROOM_KINDS[current]
    : SEQUENTIAL_ROOM_KINDS;
  return allowed.includes(next as SequentialRoomKind);
}

/** Canonical random choices for a transition, excluding the tutorial preset. */
export function roomTransitionChoices(current: RoomPreset): readonly RoomPreset[] {
  return ROOM_PRESETS.filter((preset) => preset.kind !== 'tutorial'
    && isRoomTransitionAllowed(current.kind, preset.kind));
}

export function makeRunDoors(bounds: MapRect, scale = 1): RunDoor[] {
  const depth = 4 * scale;
  const half = 6 * scale;
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const directions: Array<{ direction: RunDoorDirection; rect: MapRect }> = [
    {
      direction: 'north',
      rect: { minX: cx - half, maxX: cx + half, minY: bounds.minY, maxY: bounds.minY + depth },
    },
    {
      direction: 'right',
      rect: { minX: bounds.maxX - depth, maxX: bounds.maxX, minY: cy - half, maxY: cy + half },
    },
    {
      direction: 'south',
      rect: { minX: cx - half, maxX: cx + half, minY: bounds.maxY - depth, maxY: bounds.maxY },
    },
    {
      direction: 'left',
      rect: { minX: bounds.minX, maxX: bounds.minX + depth, minY: cy - half, maxY: cy + half },
    },
  ];
  return directions.map(({ direction, rect }) => ({
    id: `${direction}_door`,
    direction,
    label: `${direction.toUpperCase()} DOOR`,
    rect,
  }));
}

const OPPOSITE_DOOR_DIRECTION: Record<RunDoorDirection, RunDoorDirection> = {
  north: 'south',
  right: 'left',
  south: 'north',
  left: 'right',
};

/** Keep the arrival point inside the room, but outside the door's edge-latch rectangle. */
const RUN_DOOR_ENTRY_CLEARANCE = 2;

/**
 * Return the arrival point on the side opposite the door used to leave the old room.
 * For example, leaving through `right` arrives at the new room's left side, moving
 * into the room along +X. The door centre line is retained on the tangent axis.
 */
export function runDoorEntrySpawn(
  doors: readonly RunDoor[],
  direction: RunDoorDirection,
  radius: number,
): Vec2 {
  const door = doors.find((candidate) => candidate.direction === OPPOSITE_DOOR_DIRECTION[direction]);
  if (!door) throw new Error(`runDoorEntrySpawn: missing opposite door for '${direction}'`);
  const centerX = (door.rect.minX + door.rect.maxX) / 2;
  const centerY = (door.rect.minY + door.rect.maxY) / 2;
  const clearance = Math.max(0, radius) + RUN_DOOR_ENTRY_CLEARANCE;
  switch (direction) {
    case 'right':
      return { x: door.rect.maxX + clearance, y: centerY };
    case 'left':
      return { x: door.rect.minX - clearance, y: centerY };
    case 'north':
      return { x: centerX, y: door.rect.minY - clearance };
    case 'south':
      return { x: centerX, y: door.rect.maxY + clearance };
  }
}

function scaleRunRoomArea(area: MapArea): MapArea {
  if (area.shape === 'circle') {
    return { ...area, x: area.x * RUN_ROOM_SCALE, y: area.y * RUN_ROOM_SCALE, radius: area.radius * RUN_ROOM_SCALE };
  }
  return {
    ...area,
    x: area.x * RUN_ROOM_SCALE,
    y: area.y * RUN_ROOM_SCALE,
    w: area.w * RUN_ROOM_SCALE,
    h: area.h * RUN_ROOM_SCALE,
  };
}

function scaleRunRoomZones(zones: MapGameplayZoneDef[]): MapGameplayZoneDef[] {
  return zones.map((zone) => ({ ...zone, area: scaleRunRoomArea(zone.area) }));
}

function scaleRunRoomLabels(labels: MapLabelDef[]): MapLabelDef[] {
  return labels.map((label) => ({
    ...label,
    pos: { x: label.pos.x * RUN_ROOM_SCALE, y: label.pos.y * RUN_ROOM_SCALE },
    ...(label.size !== undefined ? { size: label.size * RUN_ROOM_SCALE } : {}),
  }));
}

function scaleRunRoomObstacles(obstacles: MapContent['obstacles']): MapContent['obstacles'] {
  return obstacles.map((obstacle) => ({
    ...obstacle,
    minX: obstacle.minX * RUN_ROOM_SCALE,
    minY: obstacle.minY * RUN_ROOM_SCALE,
    maxX: obstacle.maxX * RUN_ROOM_SCALE,
    maxY: obstacle.maxY * RUN_ROOM_SCALE,
  }));
}

/**
 * In test mode, the initial tutorial retains its authored presentation on the
 * compact run grid. Later rooms deliberately do not inherit its labels, gameplay
 * zones, cover or water pit: a door transition replaces the world rather than
 * leaving the previous map underneath this one. Release mode keeps the seeded
 * presentation even when its opening encounter reuses the tutorial actors.
 */
export function roomContent(preset: RoomPreset, roomId: string, mode: 'test' | 'release' = 'test'): MapContent {
  const tutorial = preset.kind === 'tutorial' && mode === 'test';
  return {
    definition: tutorial ? RUN_ROOM_MAP_DEFINITION : SEEDED_ROOM_MAP_DEFINITION,
    spawn: { ...RUN_ROOM_SPAWN },
    zones: tutorial ? scaleRunRoomZones(MAP_ZONES) : [],
    labels: [
      ...(tutorial ? scaleRunRoomLabels(MAP_LABELS) : []),
      {
        id: `room_title_${roomId}`,
        text: `${preset.title} · ${roomId}`,
        pos: { x: 0, y: -22 * RUN_ROOM_SCALE },
        color: '#fbbf24',
        size: 0.75 * RUN_ROOM_SCALE,
      },
    ],
    obstacles: tutorial ? scaleRunRoomObstacles(MAP_OBSTACLES) : [],
    rangedAutoAttack: MAP_CONTENT.rangedAutoAttack,
    debugSummons: MAP_CONTENT.debugSummons,
    actorDefs: ROOM_ACTOR_DEFS,
  };
}

export interface RoomActorSpec {
  defId: string;
  pos: Vec2;
  /** Merchant is a visible neutral NPC, not an attack target. */
  target?: boolean;
  /** Release-only difficulty multiplier; test presets leave this absent. */
  hpMultiplier?: number;
}

const FORMATION: readonly Vec2[] = [
  { x: 8, y: 8 },
  { x: 12, y: 8 },
  { x: 16, y: 8 },
  { x: 8, y: 12 },
  { x: 12, y: 12 },
  { x: 16, y: 12 },
  { x: 20, y: 8 },
  { x: 20, y: 12 },
];

const MOB_DEFS = ['trial_guard', 'trial_biped', 'trial_quadruped', 'trial_flyer', 'trial_crawler', 'training_dummy'] as const;

/** Release ordinary mobs use only authored unlock encounters and their hero-ability AI.
 * Legacy basic pattern mobs remain available to test-mode authored rooms and debug spawning. */
const RELEASE_MOB_DEFS: readonly string[] = SUBCLASS_UNLOCK_REQUIREMENTS.flatMap(
  (requirement) => requirement.mobs.map((mob) => mob.defId),
);

export function unlockRequirementForRoom(roomNumber: number): SubclassUnlockRequirement {
  if (!Number.isSafeInteger(roomNumber) || roomNumber < 1) {
    throw new Error('roomNumber must be a positive integer');
  }
  const index = (roomNumber - 1) % SUBCLASS_UNLOCK_REQUIREMENTS.length;
  return SUBCLASS_UNLOCK_REQUIREMENTS[index];
}

function formationSpec(defId: string, index: number, target = true): RoomActorSpec {
  const pos = FORMATION[index % FORMATION.length];
  return {
    defId,
    pos: { x: pos.x * RUN_ROOM_SCALE, y: pos.y * RUN_ROOM_SCALE },
    ...(target ? {} : { target: false }),
  };
}

/** Roll actor count/type/formation with the run's separate layout RNG. */
export function roomActorSpecs(preset: RoomPreset, rng: RNG): RoomActorSpec[] {
  if (preset.kind === 'tutorial') {
    const count = 1 + rng.int(3);
    return Array.from({ length: count }, (_, index) => {
      const defId = rng.int(2) === 0 ? 'tutorial_dummy' : 'tutorial_dummy_alt';
      return formationSpec(defId, index);
    });
  }
  if (preset.kind === 'merchant') return [formationSpec('room_merchant', 0, false)];
  if (preset.kind === 'boss') return [formationSpec('warden', 0)];
  if (preset.kind === 'elite') return [formationSpec('room_elite', 0)];
  if (preset.kind === 'mob') {
    const count = 4 + rng.int(3);
    return Array.from({ length: count }, (_, index) => formationSpec(MOB_DEFS[rng.int(MOB_DEFS.length)], index));
  }
  // Combined rooms deliberately combine all three authored roles without changing
  // any of their canonical definitions or controllers.
  const bossDef = rng.int(2) === 0 ? 'warden' : 'room_elite';
  return [
    formationSpec('room_merchant', 0, false),
    formationSpec(MOB_DEFS[rng.int(MOB_DEFS.length)], 1),
    formationSpec(MOB_DEFS[rng.int(MOB_DEFS.length)], 2),
    formationSpec(bossDef, 3),
  ];
}

export const RELEASE_MAX_ENEMIES = 100;
/** HP grows without a room cap; enemy population itself is capped at 100. */
export function releaseRoomDifficulty(roomNumber: number): number {
  if (!Number.isSafeInteger(roomNumber) || roomNumber < 1) throw new Error('roomNumber must be a positive integer');
  return 1 + (roomNumber - 1) * 0.10;
}

function releaseFormationSpec(defId: string, index: number, hpMultiplier: number, target = true): RoomActorSpec {
  const columns = 10;
  const column = index % columns;
  const row = Math.floor(index / columns);
  // A central aisle keeps every actor body clear of the pit at [0, 1] × [0, 1].
  // The 2.2-unit spacing also prevents overlaps for the largest boss/mob radii;
  // the extra row accommodates the merchant in a combined 100-enemy encounter.
  const lanes = [-12, -9.8, -7.6, -5.4, -3.2, 3.2, 5.4, 7.6, 9.8, 12];
  const rowLanes = [...lanes, 14.2];
  return {
    defId,
    pos: { x: lanes[column], y: rowLanes[row] ?? 14.2 + (row - 10) * 2.2 },
    hpMultiplier,
    ...(target ? {} : { target: false }),
  };
}

/**
 * The first release room reuses the authored tutorial encounter so players can
 * adapt to stationary dummies. Later release encounters are intentionally
 * independent of the authored test preset counts. A room has 1–100 enemies, at
 * most one boss/elite, and later rooms have both more enemies (up to the cap)
 * and higher HP difficulty. Thus even a 99-ordinary + boss room yields only
 * 119 XP under the release reward rules.
 */
export function releaseRoomActorSpecs(preset: RoomPreset, rng: RNG, roomNumber: number): RoomActorSpec[] {
  if (preset.kind === 'tutorial' && roomNumber === 1) return roomActorSpecs(preset, rng);
  const difficulty = releaseRoomDifficulty(roomNumber);
  if (preset.kind === 'merchant') return [releaseFormationSpec('room_merchant', 0, difficulty, false)];
  const unlock = unlockRequirementForRoom(roomNumber);
  const special = preset.kind === 'boss' || preset.kind === 'elite' || preset.kind === 'combined';
  // Boss rooms always offer the current named unlock boss. Combined rooms retain
  // the canonical warden/elite on alternating rooms while also containing a unique
  // mob, so old content and the new progression route both remain playable.
  const specialDef = preset.kind === 'elite' ? 'room_elite'
    : preset.kind === 'boss' ? unlock.bossDefId
      : roomNumber % 2 === 1 ? unlock.bossDefId
        : rng.int(2) === 0 ? 'warden' : 'room_elite';
  const ordinaryCount = special
    ? Math.min(RELEASE_MAX_ENEMIES - 1, 2 + roomNumber)
    : Math.min(RELEASE_MAX_ENEMIES, 6 + roomNumber * 2);
  const specs: RoomActorSpec[] = [];
  if (preset.kind === 'combined') specs.push(releaseFormationSpec('room_merchant', 0, difficulty, false));
  if (special) specs.push(releaseFormationSpec(specialDef, specs.length, difficulty));
  for (let index = 0; index < ordinaryCount; index += 1) {
    let defId = RELEASE_MOB_DEFS[rng.int(RELEASE_MOB_DEFS.length)];
    // Every unlock mob room introduces all three authored mobs for its subclass;
    // later random entries can still draw from the complete encounter pool.
    if ((preset.kind === 'mob' || preset.kind === 'combined') && index < unlock.mobs.length) {
      defId = unlock.mobs[index].defId;
    }
    specs.push(releaseFormationSpec(defId, specs.length, difficulty));
  }
  return specs;
}
