// engine/core/locomotion.ts
// Serializable, data-only autonomous locomotion definitions. Live movement state is
// kept in engine/sim/actor.ts; this module has no DOM, renderer, or gameplay tick rules.

import type { Vec2 } from './math.js';

export type LocomotionMode = 'ground' | 'fly';

/**
 * Optional autonomous patrol definition for an ActorDef. Waypoints are cycled in
 * order; a single waypoint is a destination at which the actor holds position.
 * `speed` defaults to ActorDef.speed and `arrivalRadius` defaults to 0.25 world units.
 */
export interface LocomotionDef {
  mode: LocomotionMode;
  waypoints: Vec2[];
  speed?: number;
  arrivalRadius?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteVec2(value: unknown): value is Vec2 {
  if (!isRecord(value)) return false;
  return typeof value.x === 'number' && Number.isFinite(value.x)
    && typeof value.y === 'number' && Number.isFinite(value.y);
}

export function validateLocomotionDef(def: unknown): string[] {
  if (!isRecord(def)) return ['expected object'];
  const errs: string[] = [];
  if (def.mode !== 'ground' && def.mode !== 'fly') errs.push("mode must be 'ground' or 'fly'");
  if (!Array.isArray(def.waypoints) || def.waypoints.length === 0) {
    errs.push('waypoints must be a non-empty array');
  } else {
    def.waypoints.forEach((point, index) => {
      if (!isFiniteVec2(point)) errs.push(`waypoints[${index}] must contain finite x/y numbers`);
    });
  }
  if (def.speed !== undefined && (
    typeof def.speed !== 'number' || !Number.isFinite(def.speed) || def.speed < 0
  )) {
    errs.push('speed must be a finite number >= 0 when present');
  }
  if (def.arrivalRadius !== undefined && (
    typeof def.arrivalRadius !== 'number' || !Number.isFinite(def.arrivalRadius) || def.arrivalRadius <= 0
  )) {
    errs.push('arrivalRadius must be a finite number > 0 when present');
  }
  return errs;
}

/** Detach nested waypoint data so definitions and live components never alias. */
export function cloneLocomotionDef(def: LocomotionDef): LocomotionDef {
  return {
    mode: def.mode,
    waypoints: def.waypoints.map((point) => ({ x: point.x, y: point.y })),
    ...(def.speed !== undefined ? { speed: def.speed } : {}),
    ...(def.arrivalRadius !== undefined ? { arrivalRadius: def.arrivalRadius } : {}),
  };
}

/** Construct an owned, validated locomotion definition at content-authoring time. */
export function createLocomotionDef(def: LocomotionDef): LocomotionDef {
  const errors = validateLocomotionDef(def);
  if (errors.length > 0) throw new Error(`invalid locomotion definition: ${errors.join('; ')}`);
  return cloneLocomotionDef(def);
}
