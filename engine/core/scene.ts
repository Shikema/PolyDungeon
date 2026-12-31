// engine/core/scene.ts
// Data-only contracts for multi-scene maps. A scene is a self-contained arena with
// bounds, spawn point, static geometry, gameplay zones and portals to other scenes.
// This module has no live state and no DOM dependencies.

import type { Vec2 } from './math.js';
import { isDamageType, isElement } from './types.js';
import type { DamageType, Element } from './types.js';

export interface SceneBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A scene area uses world coordinates; rect x/y is its center, circle x/y is its center. */
export type SceneArea =
  | { shape: 'rect'; x: number; y: number; w: number; h: number }
  | { shape: 'circle'; x: number; y: number; radius: number };

export interface SceneZoneDamage {
  amount: number;
  damageType: DamageType;
  element?: Element;
}

/**
 * Gameplay zone data. `safe` suppresses harmful status/damage zones while the player
 * is inside it; `info` is presentation only. Effect timing is data, not engine balance.
 */
export interface SceneZoneDef {
  id: string;
  label: string;
  area: SceneArea;
  kind: 'status' | 'damage' | 'safe' | 'info' | 'skill';
  statusId?: string;
  /** For skill zones: grant/reacquire this owned skill on zone entry. */
  skillId?: string;
  /** For status zones: explicitly remove these statuses before applying `statusId`. */
  removesStatusIds?: string[];
  damage?: SceneZoneDamage;
  applyEveryMs?: number;
}

/**
 * Presentation-only floor depression. Pits deliberately live outside gameplay zones
 * and obstacles: they never participate in collision, line of sight, navigation or
 * damage. `depth` is a rendering cue in world units, not a physics measurement.
 */
export interface ScenePitDef {
  id: string;
  area: SceneArea;
  depth?: number;
}

export interface ScenePortalDef {
  id: string;
  label: string;
  area: SceneArea;
  toSceneId: string;
  /** Destination position in the target scene. */
  spawn: Vec2;
}

export interface SceneObstacleDef {
  id: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A content actor placement; actor definitions remain in DefinitionSet. */
export interface SceneActorPlacement {
  id?: string;
  defId: string;
  pos: Vec2;
}

/** A visual map label. Labels are presentation only and never affect gameplay. */
export interface SceneLabelDef {
  id: string;
  text: string;
  pos: Vec2;
  color?: string;
  /** Approximate world-space text height. */
  size?: number;
}

export interface SceneDef {
  id: string;
  label: string;
  bounds: SceneBounds;
  spawn: Vec2;
  zones?: SceneZoneDef[];
  /** Dark floor zones with a visual depth cue; never gameplay zones. */
  pits?: ScenePitDef[];
  portals?: ScenePortalDef[];
  obstacles?: SceneObstacleDef[];
  actors?: SceneActorPlacement[];
  labels?: SceneLabelDef[];
  /** Opt-in automatic ranged vertical slice; absent keeps the legacy melee-only loop. */
  rangedAutoAttack?: boolean;
}

export interface SceneCatalog {
  initialSceneId: string;
  scenes: SceneDef[];
}

export function sceneAreaCenter(area: SceneArea): Vec2 {
  return { x: area.x, y: area.y };
}

export function pointInSceneArea(pos: Vec2, area: SceneArea): boolean {
  if (area.shape === 'circle') return Math.hypot(pos.x - area.x, pos.y - area.y) <= area.radius;
  return Math.abs(pos.x - area.x) <= area.w / 2 && Math.abs(pos.y - area.y) <= area.h / 2;
}

export function pointInSceneBounds(pos: Vec2, bounds: SceneBounds): boolean {
  return pos.x >= bounds.minX && pos.x <= bounds.maxX && pos.y >= bounds.minY && pos.y <= bounds.maxY;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validVec(value: unknown): value is Vec2 {
  const v = record(value);
  return !!v && finite(v.x) && finite(v.y);
}

function validBounds(value: unknown): value is SceneBounds {
  const b = record(value);
  return !!b && finite(b.minX) && finite(b.minY) && finite(b.maxX) && finite(b.maxY) && b.minX < b.maxX && b.minY < b.maxY;
}

function validArea(value: unknown): value is SceneArea {
  const a = record(value);
  if (!a || (a.shape !== 'rect' && a.shape !== 'circle') || !finite(a.x) || !finite(a.y)) return false;
  if (a.shape === 'rect') return finite(a.w) && a.w > 0 && finite(a.h) && a.h > 0;
  return finite(a.radius) && a.radius > 0;
}

function validateArea(area: unknown, path: string, errs: string[]): void {
  if (!validArea(area)) errs.push(`${path} must be a positive rect or circle`);
}

function validateVec(value: unknown, path: string, errs: string[]): void {
  if (!validVec(value)) errs.push(`${path} must be a finite {x,y} point`);
}

/**
 * Validate the complete catalog, including portal targets and destination spawns.
 * The function accepts unknown so content errors are reported instead of crashing a
 * game session with an opaque undefined access.
 */
export function validateSceneCatalog(catalog: unknown): string[] {
  const errs: string[] = [];
  const root = record(catalog);
  if (!root) return ['scene catalog must be an object'];
  if (!Array.isArray(root.scenes)) return ['scenes must be an array'];
  if (typeof root.initialSceneId !== 'string' || root.initialSceneId.length === 0) {
    errs.push('initialSceneId must be a non-empty string');
  }

  const scenes = root.scenes;
  const byId = new Map<string, Record<string, unknown>>();
  const ids = new Set<string>();
  scenes.forEach((raw, i) => {
    const path = `scenes[${i}]`;
    const s = record(raw);
    if (!s) {
      errs.push(`${path} must be an object`);
      return;
    }
    if (typeof s.id !== 'string' || s.id.length === 0) errs.push(`${path}.id must be a non-empty string`);
    else if (ids.has(s.id)) errs.push(`${path}.id duplicates '${s.id}'`);
    else {
      ids.add(s.id);
      byId.set(s.id, s);
    }
    if (typeof s.label !== 'string' || s.label.length === 0) errs.push(`${path}.label must be a non-empty string`);
    if (s.rangedAutoAttack !== undefined && typeof s.rangedAutoAttack !== 'boolean') {
      errs.push(`${path}.rangedAutoAttack must be boolean when present`);
    }
    if (!validBounds(s.bounds)) errs.push(`${path}.bounds must be a finite min<max rectangle`);
    if (!validVec(s.spawn)) errs.push(`${path}.spawn must be a finite {x,y} point`);
    else if (validBounds(s.bounds) && !pointInSceneBounds(s.spawn, s.bounds)) errs.push(`${path}.spawn is outside bounds`);

    for (const key of ['zones', 'pits', 'portals', 'obstacles', 'actors', 'labels'] as const) {
      if (s[key] !== undefined && !Array.isArray(s[key])) errs.push(`${path}.${key} must be an array when present`);
    }

    if (Array.isArray(s.zones)) {
      const zoneIds = new Set<string>();
      s.zones.forEach((rawZone, j) => {
        const zp = `${path}.zones[${j}]`;
        const z = record(rawZone);
        if (!z) {
          errs.push(`${zp} must be an object`);
          return;
        }
        if (typeof z.id !== 'string' || z.id.length === 0) errs.push(`${zp}.id must be a non-empty string`);
        else if (zoneIds.has(z.id)) errs.push(`${zp}.id duplicates '${z.id}'`);
        else zoneIds.add(z.id);
        if (typeof z.label !== 'string' || z.label.length === 0) errs.push(`${zp}.label must be a non-empty string`);
        validateArea(z.area, `${zp}.area`, errs);
        if (z.kind !== 'status' && z.kind !== 'damage' && z.kind !== 'safe' && z.kind !== 'info' && z.kind !== 'skill') {
          errs.push(`${zp}.kind must be status, damage, safe, info or skill`);
        }
        if (z.kind === 'skill' && (typeof z.skillId !== 'string' || z.skillId.length === 0)) {
          errs.push(`${zp}.skillId is required for a skill zone`);
        }
        if (z.skillId !== undefined && (typeof z.skillId !== 'string' || z.skillId.length === 0)) {
          errs.push(`${zp}.skillId must be a non-empty string`);
        }
        if (z.kind !== 'skill' && z.skillId !== undefined) {
          errs.push(`${zp}.skillId requires a skill zone`);
        }
        if (z.kind === 'status' && (typeof z.statusId !== 'string' || z.statusId.length === 0)) {
          errs.push(`${zp}.statusId is required for a status zone`);
        }
        if (z.statusId !== undefined && (typeof z.statusId !== 'string' || z.statusId.length === 0)) {
          errs.push(`${zp}.statusId must be a non-empty string`);
        }
        if (z.removesStatusIds !== undefined) {
          if (z.kind !== 'status') errs.push(`${zp}.removesStatusIds requires a status zone`);
          if (!Array.isArray(z.removesStatusIds) || z.removesStatusIds.some((id) => typeof id !== 'string' || id.length === 0)) {
            errs.push(`${zp}.removesStatusIds must be an array of non-empty strings`);
          }
        }
        if (z.applyEveryMs !== undefined && (!finite(z.applyEveryMs) || z.applyEveryMs <= 0)) {
          errs.push(`${zp}.applyEveryMs must be > 0`);
        }
        if (z.kind === 'damage') {
          const d = record(z.damage);
          if (!d) errs.push(`${zp}.damage is required for a damage zone`);
          else {
            if (!finite(d.amount) || d.amount < 0) errs.push(`${zp}.damage.amount must be >= 0`);
            if (typeof d.damageType !== 'string' || !isDamageType(d.damageType)) errs.push(`${zp}.damage.damageType is invalid`);
            if (d.element !== undefined && (typeof d.element !== 'string' || !isElement(d.element))) errs.push(`${zp}.damage.element is invalid`);
          }
        }
      });
    }

    if (Array.isArray(s.pits)) {
      const pitIds = new Set<string>();
      s.pits.forEach((rawPit, j) => {
        const pp = `${path}.pits[${j}]`;
        const pit = record(rawPit);
        if (!pit) {
          errs.push(`${pp} must be an object`);
          return;
        }
        if (typeof pit.id !== 'string' || pit.id.length === 0) errs.push(`${pp}.id must be a non-empty string`);
        else if (pitIds.has(pit.id)) errs.push(`${pp}.id duplicates '${pit.id}'`);
        else pitIds.add(pit.id);
        validateArea(pit.area, `${pp}.area`, errs);
        if (pit.depth !== undefined && (!finite(pit.depth) || pit.depth <= 0)) {
          errs.push(`${pp}.depth must be > 0 when present`);
        }
      });
    }

    if (Array.isArray(s.obstacles)) {
      const obstacleIds = new Set<string>();
      s.obstacles.forEach((rawObstacle, j) => {
        const op = `${path}.obstacles[${j}]`;
        const o = record(rawObstacle);
        if (!o) {
          errs.push(`${op} must be an object`);
          return;
        }
        if (typeof o.id !== 'string' || o.id.length === 0) errs.push(`${op}.id must be a non-empty string`);
        else if (obstacleIds.has(o.id)) errs.push(`${op}.id duplicates '${o.id}'`);
        else obstacleIds.add(o.id);
        const minX = o.minX;
        const minY = o.minY;
        const maxX = o.maxX;
        const maxY = o.maxY;
        if (!finite(minX) || !finite(minY) || !finite(maxX) || !finite(maxY)) {
          errs.push(`${op} must have finite coordinates`);
          return;
        }
        if (!(minX < maxX) || !(minY < maxY)) errs.push(`${op} must have min<max coordinates`);
      });
    }

    if (Array.isArray(s.actors)) {
      const actorIds = new Set<string>();
      s.actors.forEach((rawActor, j) => {
        const ap = `${path}.actors[${j}]`;
        const a = record(rawActor);
        if (!a) {
          errs.push(`${ap} must be an object`);
          return;
        }
        if (typeof a.defId !== 'string' || a.defId.length === 0) errs.push(`${ap}.defId must be a non-empty string`);
        if (a.id !== undefined) {
          if (typeof a.id !== 'string' || a.id.length === 0) errs.push(`${ap}.id must be a non-empty string`);
          else if (actorIds.has(a.id)) errs.push(`${ap}.id duplicates '${a.id}'`);
          else actorIds.add(a.id);
        }
        validateVec(a.pos, `${ap}.pos`, errs);
        if (validVec(a.pos) && validBounds(s.bounds) && !pointInSceneBounds(a.pos, s.bounds)) errs.push(`${ap}.pos is outside bounds`);
      });
    }

    if (Array.isArray(s.labels)) {
      const labelIds = new Set<string>();
      s.labels.forEach((rawLabel, j) => {
        const lp = `${path}.labels[${j}]`;
        const label = record(rawLabel);
        if (!label) {
          errs.push(`${lp} must be an object`);
          return;
        }
        if (typeof label.id !== 'string' || label.id.length === 0) errs.push(`${lp}.id must be a non-empty string`);
        else if (labelIds.has(label.id)) errs.push(`${lp}.id duplicates '${label.id}'`);
        else labelIds.add(label.id);
        if (typeof label.text !== 'string' || label.text.length === 0) errs.push(`${lp}.text must be a non-empty string`);
        validateVec(label.pos, `${lp}.pos`, errs);
        if (label.color !== undefined && typeof label.color !== 'string') errs.push(`${lp}.color must be a string`);
        if (label.size !== undefined && (!finite(label.size) || label.size <= 0)) errs.push(`${lp}.size must be > 0`);
      });
    }
  });

  if (typeof root.initialSceneId === 'string' && !byId.has(root.initialSceneId)) {
    errs.push(`initialSceneId references missing scene '${root.initialSceneId}'`);
  }

  scenes.forEach((raw, i) => {
    const s = record(raw);
    if (!s || !Array.isArray(s.portals)) return;
    const path = `scenes[${i}].portals`;
    const portalIds = new Set<string>();
    s.portals.forEach((rawPortal, j) => {
      const pp = `${path}[${j}]`;
      const p = record(rawPortal);
      if (!p) {
        errs.push(`${pp} must be an object`);
        return;
      }
      if (typeof p.id !== 'string' || p.id.length === 0) errs.push(`${pp}.id must be a non-empty string`);
      else if (portalIds.has(p.id)) errs.push(`${pp}.id duplicates '${p.id}'`);
      else portalIds.add(p.id);
      if (typeof p.label !== 'string' || p.label.length === 0) errs.push(`${pp}.label must be a non-empty string`);
      validateArea(p.area, `${pp}.area`, errs);
      if (typeof p.toSceneId !== 'string' || p.toSceneId.length === 0) errs.push(`${pp}.toSceneId must be a non-empty string`);
      else if (!byId.has(p.toSceneId)) errs.push(`${pp}.toSceneId references missing scene '${p.toSceneId}'`);
      validateVec(p.spawn, `${pp}.spawn`, errs);
      const target = typeof p.toSceneId === 'string' ? byId.get(p.toSceneId) : undefined;
      if (target && validVec(p.spawn) && validBounds(target.bounds) && !pointInSceneBounds(p.spawn, target.bounds)) {
        errs.push(`${pp}.spawn is outside the target scene bounds`);
      }
    });
  });

  return errs;
}
