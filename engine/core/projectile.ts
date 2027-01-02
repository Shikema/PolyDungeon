// Data-driven projectile contracts and serializable live state.
// This module is DOM-free and contains no scene or renderer policy.

import type { DamageType, Element, Team } from './types.js';
import type { Vec2 } from './math.js';
import type { PullSpec } from './definitions.js';

/** Immutable motion/collision data for one projectile kind. */
export interface ProjectileDef {
  id: string;
  /** World units per second. */
  speed: number;
  /** Collision radius in world units. */
  radius: number;
  /** Maximum flight time; the projectile expires at this limit even in open space. */
  lifetimeMs: number;
  /** Maximum travel distance in world units. */
  range: number;
  /** Continue through opposing actors instead of expiring on the first actor hit. */
  pierce?: boolean;
  /** Static walls stop the projectile by default. Bounds always stop it. */
  collideWithObstacles?: boolean;
  /** Presentation-only colour consumed by the view adapter. */
  viewColor?: number;
}

/**
 * Mutable projectile state. Motion and combat payload are folded at spawn so an
 * in-flight shot has deterministic semantics and survives JSON save/load without
 * reconstructing renderer objects or hidden state.
 */
export interface ProjectileInstance {
  id: string;
  defId: string;
  abilityId: string;
  sourceId: string;
  /** Faction at spawn; later actor removal does not retroactively change ownership. */
  sourceTeam: Team;
  pos: Vec2;
  /** Normalized direction captured at activation (non-homing vertical slice). */
  dir: Vec2;
  speed: number;
  radius: number;
  remainingMs: number;
  remainingDistance: number;
  damageType: DamageType;
  element?: Element;
  baseAmount: number;
  appliesStatusIds: string[];
  /** Optional pull payload folded from the ability at spawn and saved with the shot. */
  pull?: PullSpec;
  pierce: boolean;
  collideWithObstacles: boolean;
  /** Actors already hit by a piercing shot; prevents duplicate hits on later steps. */
  hitIds: string[];
  /** Optional scene-owned actor pool captured at spawn; absent means the world pool. */
  targetPool?: string[];
  /** Explicit primary target, used to attribute an expired shot as a miss. */
  targetId?: string;
  /** Captured origin and outbound distance for a returning projectile. */
  originPos?: Vec2;
  returnAtDistance?: number;
  returnPhase?: 'outbound' | 'return';
  distanceTravelled?: number;
  returnSpeedMult?: number;
  /** A new phase may hit an actor again; outbound hits remain in hitIds. */
  returnHitIds?: string[];
}

function finitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function validateProjectileDef(def: unknown): string[] {
  const errs: string[] = [];
  if (typeof def !== 'object' || def === null) return ['expected object'];
  const d = def as Record<string, unknown>;
  if (typeof d.id !== 'string' || d.id.length === 0) errs.push('id must be a non-empty string');
  for (const key of ['speed', 'radius', 'lifetimeMs', 'range'] as const) {
    if (!finitePositive(d[key])) errs.push(`${key} must be a finite number > 0`);
  }
  if (d.pierce !== undefined && typeof d.pierce !== 'boolean') errs.push('pierce must be boolean when present');
  if (d.collideWithObstacles !== undefined && typeof d.collideWithObstacles !== 'boolean') {
    errs.push('collideWithObstacles must be boolean when present');
  }
  if (d.viewColor !== undefined) {
    if (typeof d.viewColor !== 'number' || !Number.isInteger(d.viewColor) || d.viewColor < 0 || d.viewColor > 0xffffff) {
      errs.push('viewColor must be a 24-bit hex integer when present');
    }
  }
  return errs;
}
