// game/view-state.ts
// The renderer's ONLY input: a map-agnostic view model. Renderers never see map
// internals — they draw exactly what ViewState describes.

import type { ZoneShape } from '../engine/core/definitions.js';
import type { EnemyPartDef } from '../engine/core/assembly.js';

export interface ViewZone {
  shape: ZoneShape;
  /** World-space center of the zone. */
  offset?: { x: number; y: number };
  color: 'danger' | 'safe' | 'status-slow' | 'status-burn' | 'ideas' | 'link' | 'portal' | 'pit';
  /** Canonical terrain depth for a real map pit; never a boss presentation pit. */
  depth?: number;
  label?: string;
  /** Telegraph growth (0..1): radius is shown as fullR * growth. Only for circles. */
  radius: number;
  /** Uniform growth factor for non-circle shapes (telegraph). 1 = full size. */
  scale?: number;
  /** Draw the bright boundary/outline (default true). The growing fill core sets false. */
  outline?: boolean;
  opacity: number;
}

export interface ViewProjectile {
  id: string;
  defId: string;
  x: number;
  y: number;
  dir: { x: number; y: number };
  radius: number;
  color: number;
}

export interface ViewActor {
  id: string;
  kind: 'player' | 'boss' | 'elite' | 'dummy' | 'minion' | 'hazard' | 'deployable';
  x: number;
  y: number;
  /** Half-size in world units (visual square). */
  half: number;
  color: number; // hex
  alive: boolean;
  /** Optional presentation metadata for compact actor info and debug adapters. */
  name?: string;
  hp?: number;
  maxHp?: number;
  /** Live pattern-AI profile shown by the compact actor label. */
  ai?: string;
  /** Skeleton, assembly, or actor-definition identifier shown by the compact label. */
  base?: string;
  /** Optional data-only primitive parts. Absent means the legacy colored cube/square. */
  parts?: EnemyPartDef[];
  /** Attack animation nudge 0..1 (optional scale bump). */
  pulse?: number;
  /** Data-only ability cast cue for future skeleton/animation adapters. */
  cast?: {
    abilityId: string;
    animationId?: string;
    progress: number;
    remainingMs: number;
  };
}

/** Whether an actor is a living target for playground target rings. */
export function isTargetViewActor(actor: ViewActor): boolean {
  return actor.alive && actor.kind !== 'player' && actor.kind !== 'hazard' && actor.kind !== 'deployable';
}

/** Ordinary enemies, elites and bosses use the compact four-line actor label. */
export function isActorLabelViewActor(actor: ViewActor): boolean {
  return isTargetViewActor(actor) && (actor.kind === 'dummy' || actor.kind === 'elite' || actor.kind === 'boss');
}

/** A blocking wall from the world's obstacle list (drawn as a dark block). */
export interface ViewWall {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A world-space map label, rendered by both renderer adapters. */
export interface ViewLabel {
  text: string;
  x: number;
  y: number;
  color?: string;
  /** Approximate world-space text height. */
  size?: number;
}

export interface ViewState {
  arena: { w: number; h: number };
  /** Camera focus (player position) — large maps follow it instead of fitting all. */
  focus: { x: number; y: number };
  /**
   * Optional rectangle requested for whole-scene/court framing (e.g. the boss court
   * while the fight is armed). Wide renderers may fit it; the 3D portrait view uses
   * a bounded player-follow camera instead of shrinking the player to fit it.
   */
  focusRect?: { x: number; y: number; w: number; h: number };
  timeMs: number;
  actors: ViewActor[];
  /** Transient shots are presentation-only; simulation remains in World.projectiles. */
  projectiles?: ViewProjectile[];
  zones: ViewZone[];
  walls: ViewWall[];
  labels?: ViewLabel[];
  hud: { title: string; lines: Array<[string, string]>; msg: string };
}
