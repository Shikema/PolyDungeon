// game/view-state.ts
// The renderer's ONLY input: a map-agnostic view model. Renderers never see map
// internals — they draw exactly what ViewState describes.

import type { ZoneShape } from '../engine/core/definitions.js';
import type { EnemyPartDef } from '../engine/core/assembly.js';
import type { EnemyAbilityCue, EnemyMotionCue } from './enemy-presentation.js';
import type { CombatFeedbackView } from './combat-feedback.js';
import type { MinimapView, PlayerPanelView } from './player-hud.js';

export interface ViewTerrainCell {
  id: string;
  chunkId: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  elevation: number;
  baseElevation: number;
  kind: 'floor' | 'pit';
  pitDepth: number;
  collapsed: boolean;
  liquid?: {
    kind: string;
    depth: number;
    surfaceElevation: number;
  };
}

export interface ViewZone {
  shape: ZoneShape;
  /** World-space center of the zone. */
  offset?: { x: number; y: number };
  color: 'danger' | 'safe' | 'status-slow' | 'status-burn' | 'ideas' | 'link' | 'portal' | 'pit';
  /** Canonical terrain depth for a real map pit; never a boss presentation pit. */
  depth?: number;
  /** Rim/top elevation for a real map pit, in the map's Z/height coordinates. */
  rimElevation?: number;
  /** Ground height for gameplay overlays; defaults to zero for legacy arenas. */
  elevation?: number;
  /** Liquid presentation metadata. The renderer never changes liquid rules. */
  liquid?: {
    kind: string;
    /** Depth measured upward from the canonical pit bottom. */
    depth: number;
    /** Absolute liquid-surface elevation from the map runtime. */
    surfaceElevation: number;
  };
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
  kind: 'player' | 'boss' | 'elite' | 'dummy' | 'minion' | 'hazard' | 'deployable' | 'merchant';
  x: number;
  y: number;
  /** Feet height from the canonical MapRuntime; zero for legacy arena actors. */
  z?: number;
  /** Half-size in world units (visual square). */
  half: number;
  /** Floor effect marker: keep its zone, suppress the body but draw ability cues/motion. */
  groundZone?: boolean;
  color: number; // hex
  alive: boolean;
  /** Optional presentation metadata for compact actor info and debug adapters. */
  name?: string;
  /** Human-readable label used by world overlays without changing legacy `name` metadata. */
  displayName?: string;
  hp?: number;
  maxHp?: number;
  /** Live pattern-AI profile shown by the compact actor label. */
  ai?: string;
  /** Skeleton, assembly, or actor-definition identifier shown by the compact label. */
  base?: string;
  /** Authored data-only primitive parts. Absent means no authored assembly. */
  parts?: EnemyPartDef[];
  /** Fallback readable primitive body used when an actor has no authored assembly. */
  modelParts?: EnemyPartDef[];
  /** Attack animation nudge 0..1 (optional scale bump). */
  pulse?: number;
  /** Short-lived hero activation effect; presentation only, never gameplay state. */
  heroFeedback?: {
    color: number;
    progress: number;
    abilityId?: string;
    animationId?: string;
    kind?: 'melee' | 'projectile' | 'area' | 'support' | 'summon' | 'control' | 'basic';
    targetId?: string;
    targetPos?: { x: number; y: number };
  };
  /** Data-only ability cast cue for skeleton/animation adapters. */
  cast?: {
    abilityId: string;
    animationId?: string;
    progress: number;
    remainingMs: number;
  };
  /** Cue identity for the active cast; absent while idle. */
  activeCueId?: string;
  /** Pattern-AI cast is separate from AbilityDef cast state. */
  patternCast?: {
    patternId: string;
    abilityId?: string;
    animationId: string;
    stage: 'telegraph' | 'active' | 'recovery';
    progress: number;
    remainingMs: number;
  };
  /** Enemy ability sigils, derived from the actor's real definition/AI metadata. */
  abilityCues?: EnemyAbilityCue[];
  /** Presentation-only locomotion vector used by both renderer adapters. */
  motion?: EnemyMotionCue;
}

/** Whether an actor is a living target for playground target rings. */
export function isTargetViewActor(actor: ViewActor): boolean {
  return actor.alive && !actor.groundZone && actor.kind !== 'player' && actor.kind !== 'hazard' && actor.kind !== 'deployable' && actor.kind !== 'merchant';
}

/** Ordinary enemies, elites and bosses use a compact HP bar, never overhead text. */
export function isActorHpBarViewActor(actor: ViewActor): boolean {
  return isTargetViewActor(actor) && (actor.kind === 'dummy' || actor.kind === 'elite' || actor.kind === 'boss');
}

/** @deprecated Use isActorHpBarViewActor for renderer presentation. */
export function isActorLabelViewActor(actor: ViewActor): boolean {
  return isActorHpBarViewActor(actor);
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

export interface ViewPresentationOptions {
  /** Presentation only: suppress rapid pulses without removing zones or hints. */
  noFlashing?: boolean;
}

export interface ViewState {
  /** Exact accessibility mode is also available to renderer adapters. */
  flashing?: 'normal' | 'no-flashing';
  /** Boolean convenience for renderers and tests; equivalent to `flashing`. */
  noFlashing?: boolean;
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
  /** Floor-effect presentation markers; deliberately separate from solid actor bodies. */
  groundMarkers?: ViewActor[];
  /** Bounded post-pipeline hit feedback; never part of canonical world/save state. */
  combatFeedback?: CombatFeedbackView[];
  /** Transient shots are presentation-only; simulation remains in World.projectiles. */
  projectiles?: ViewProjectile[];
  zones: ViewZone[];
  /** Present for chunk maps; absent for legacy/arena views. */
  terrain?: ViewTerrainCell[];
  walls: ViewWall[];
  labels?: ViewLabel[];
  /** Canonical player information panel and live minimap, when supplied by a session view. */
  playerPanel?: PlayerPanelView;
  minimap?: MinimapView;
  hud: { title: string; lines: Array<[string, string]>; msg: string };
}

/** Authored or legacy parts take precedence; complete fallback models fill the
 * legacy cube path when no parts are supplied. */
export function viewActorModelParts(actor: ViewActor): EnemyPartDef[] | undefined {
  if (actor.parts && actor.parts.length > 0) return actor.parts;
  if (actor.modelParts && actor.modelParts.length > 0) return actor.modelParts;
  return undefined;
}

export function isViewNoFlashing(view: ViewState): boolean {
  return view.noFlashing === true || view.flashing === 'no-flashing';
}
