// Serializable run/room state. This module deliberately has no session or renderer
// dependencies so layout and save regressions can run in pure Node.

import type { MapRect } from '../engine/core/map.js';
import type { AbilityOffer } from '../engine/core/ability-pool.js';
import type { DeathLogEntry } from './death-log.js';

export type RunDoorDirection = 'north' | 'right' | 'south' | 'left';

/** Serializable, room-scoped acquisition reward. Offers are snapshots, not live skill state. */
export interface RunRoomReward {
  roomId: string;
  offers: AbilityOffer[];
  status: 'pending' | 'claimed';
}

export interface RunDoor {
  id: string;
  direction: RunDoorDirection;
  label: string;
  rect: MapRect;
}

export interface RunState {
  version: 1;
  /** Authored presets are test-mode; release runs use the release encounter generator. */
  mode: 'test' | 'release';
  seed: number;
  /** Separate layout RNG state; combat/world RNG remains canonical in World. */
  rngState: number;
  roomCounter: number;
  currentRoomId: string;
  currentPresetId: string;
  /** Ordered room-instance path and the set of instances that must never be revisited. */
  path: string[];
  visitedIds: string[];
  /** One entry per transition; together with path this reproduces the exact route. */
  doorDirections: RunDoorDirection[];
  /** Persistent per-room locks; old room records remain even after the room unloads. */
  lockedDoors: Record<string, string[]>;
  /** Current room doors and the authored door layout retained for every visited room. */
  doors: RunDoor[];
  roomDoors: Record<string, RunDoor[]>;
  /** Entry-edge latch, restored with the run so loading cannot retrigger a door. */
  doorOccupancy: Record<string, boolean>;
  /** Current ordinary release room's offer choice; absent in test mode and special rooms. */
  roomReward?: RunRoomReward;
  /** Latest lethal attribution for the death menu; optional in older v2 snapshots. */
  deathLog?: DeathLogEntry;
}

/** Return the reward belonging to the current room, never a reward from an unloaded room. */
export function currentRunRoomReward(state: RunState | undefined): RunRoomReward | undefined {
  const reward = state?.roomReward;
  return reward && state && reward.roomId === state.currentRoomId ? reward : undefined;
}

export function pendingRunRoomReward(state: RunState | undefined): RunRoomReward | undefined {
  const reward = currentRunRoomReward(state);
  return reward?.status === 'pending' && reward.offers.length > 0 ? reward : undefined;
}

export function cloneRunState(state: RunState): RunState {
  return JSON.parse(JSON.stringify(state)) as RunState;
}

/**
 * Normalize the small, additive run-state extension when reading a v2 snapshot made
 * during development. Current snapshots always contain all fields; older run snapshots
 * still restore their room and locks without inventing a door transition.
 */
export function normalizeRunState(state: RunState): RunState {
  const doors = Array.isArray(state.doors) ? state.doors : [];
  const currentRoomId = state.currentRoomId;
  const normalized: RunState = {
    ...state,
    mode: state.mode === 'release' ? 'release' : 'test',
    path: Array.isArray(state.path) ? state.path : [currentRoomId],
    visitedIds: Array.isArray(state.visitedIds) ? state.visitedIds : [currentRoomId],
    doorDirections: Array.isArray(state.doorDirections) ? state.doorDirections : [],
    lockedDoors: state.lockedDoors && typeof state.lockedDoors === 'object' ? state.lockedDoors : {},
    doors,
    roomDoors: state.roomDoors && typeof state.roomDoors === 'object'
      ? state.roomDoors
      : { [currentRoomId]: JSON.parse(JSON.stringify(doors)) as RunDoor[] },
    doorOccupancy: state.doorOccupancy && typeof state.doorOccupancy === 'object' ? state.doorOccupancy : {},
  };
  const reward = state.roomReward;
  const status = reward?.status === 'pending' || reward?.status === 'claimed' ? reward.status : undefined;
  if (reward && status && reward.roomId === currentRoomId && Array.isArray(reward.offers)) {
    const offers = JSON.parse(JSON.stringify(reward.offers)) as AbilityOffer[];
    // An empty pending reward is a resolved room, not a soft-lock. Normal generation
    // also uses this status when no catalog entry is eligible.
    normalized.roomReward = {
      roomId: reward.roomId,
      offers,
      status: status === 'pending' && offers.length === 0 ? 'claimed' : status,
    };
  } else {
    delete normalized.roomReward;
  }
  return normalized;
}
