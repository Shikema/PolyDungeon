// engine/sim/input.ts
// Input CONTRACTS — pure data, no DOM. An input adapter (keyboard/touch/gamepad) maps
// raw device events into these commands; simulation consumes commands once per fixed
// step. Commands carry intent only — never combat formulas.

import type { Vec2 } from '../core/math.js';

/** A discrete ability request. String form is the simple hotkey/auto-target form. */
export interface AbilityAction {
  abilityId: string;
  /** Optional explicit target; otherwise the ability's targeting rule chooses one. */
  targetId?: string;
  /** Ground target for `point` abilities, in world coordinates. */
  targetPos?: Vec2;
  /** Optional scene-owned actor pool. When present, only these actors are eligible. */
  targetPool?: readonly string[];
}

export type AbilityActionInput = string | AbilityAction;

/** One-shot dodge request with a snapshot of the current movement direction. */
export interface DodgeRequest {
  actorId: string;
  direction: Vec2;
}

export interface InputCommand {
  actorId: string;
  /** Desired movement direction (unit-ish; length is clamped to 1 by simulation). */
  moveX: number;
  moveY: number;
  /** Optional ability activation requests by id or explicit target request. */
  actions?: AbilityActionInput[];
  /** One-shot active dodge request. Direction comes only from moveX/moveY. */
  dodge?: boolean;
}

/** Neutral command (no movement, no actions). */
export const idleCommand = (actorId: string): InputCommand => ({ actorId, moveX: 0, moveY: 0 });

/**
 * Pure mapping from an abstract control snapshot to an InputCommand. Keyboard, touch
 * sticks, and gamepad adapters all reduce to this same shape, so the simulation never
 * knows about devices. `keys` entries are adapter-defined tokens (e.g. 'ArrowUp', 'w').
 */
export function commandFromKeys(actorId: string, keys: ReadonlySet<string>, mapping?: KeyMapping): InputCommand {
  const up = mapping?.up ?? ['ArrowUp', 'w', 'W'];
  const down = mapping?.down ?? ['ArrowDown', 's', 'S'];
  const left = mapping?.left ?? ['ArrowLeft', 'a', 'A'];
  const right = mapping?.right ?? ['ArrowRight', 'd', 'D'];
  const any = (list: readonly string[]) => list.some((k) => keys.has(k));
  let x = 0;
  let y = 0;
  if (any(left)) x -= 1;
  if (any(right)) x += 1;
  if (any(up)) y -= 1;
  if (any(down)) y += 1;
  const len = Math.hypot(x, y);
  if (len > 1) {
    x /= len;
    y /= len;
  }
  return { actorId, moveX: x, moveY: y };
}

export interface KeyMapping {
  up?: readonly string[];
  down?: readonly string[];
  left?: readonly string[];
  right?: readonly string[];
}

/** Clamp a command's movement vector length to 1 (pure). */
export function normalizeCommand(cmd: InputCommand): InputCommand {
  const len = Math.hypot(cmd.moveX, cmd.moveY);
  if (len <= 1 || len === 0) return { ...cmd, moveX: cmd.moveX, moveY: cmd.moveY };
  return {
    actorId: cmd.actorId,
    moveX: cmd.moveX / len,
    moveY: cmd.moveY / len,
    actions: cmd.actions,
    ...(cmd.dodge === undefined ? {} : { dodge: cmd.dodge }),
  };
}
