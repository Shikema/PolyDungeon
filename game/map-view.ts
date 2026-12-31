// game/map-view.ts
// Renderer-facing view model for the replacement map. It consumes ViewState only;
// terrain and gameplay remain in the engine/session rather than in the renderer.

import type { Actor } from '../engine/sim/actor.js';
import type { MapRect, MapSegmentState } from '../engine/core/map.js';
import { activeAttacks, beatSpinElapsed, patternBeats } from '../engine/sim/boss.js';
import { abilityCastView } from '../engine/sim/abilities.js';
import { skillsetView } from '../engine/sim/skillset.js';
import { assemblyViewParts } from './assembly-view.js';
import { groundZoneView } from './ground-zone-view.js';
import { actorStatusMetadata, formatHp } from './actor-label.js';
import { projectileViews } from './projectile-view.js';
import { fieldView, toViewZone } from './field-view.js';
import { activeMapArena, type MapSession } from './map-session.js';
import type { MapArea, MapGameplayZoneDef } from './content/map.js';
import { BOSS_COURT } from './content/field.js';
import type { ViewActor, ViewLabel, ViewState, ViewZone } from './view-state.js';

function rectView(rect: MapRect, color: ViewZone['color'], label = '', opacity = 0.16): ViewZone {
  return {
    shape: { shape: 'aabb', w: rect.maxX - rect.minX, h: rect.maxY - rect.minY },
    offset: { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 },
    color,
    label,
    radius: 0,
    opacity,
    outline: true,
  };
}

function areaView(area: MapArea, color: ViewZone['color'], label: string, opacity: number): ViewZone {
  if (area.shape === 'circle') {
    return {
      shape: { shape: 'circle', radius: area.radius },
      offset: { x: area.x, y: area.y },
      color,
      label,
      radius: area.radius,
      opacity,
      outline: true,
    };
  }
  return rectView(
    { minX: area.x - area.w / 2, minY: area.y - area.h / 2, maxX: area.x + area.w / 2, maxY: area.y + area.h / 2 },
    color,
    label,
    opacity,
  );
}

function zoneColor(zone: MapGameplayZoneDef): ViewZone['color'] {
  if (zone.kind === 'safe') return 'safe';
  if (zone.kind === 'damage') return 'danger';
  if (zone.kind === 'status') return zone.statusId === 'chilled' ? 'status-slow' : 'status-burn';
  return 'ideas';
}

function terrainViews(segments: Iterable<MapSegmentState>): ViewZone[] {
  const zones: ViewZone[] = [];
  for (const segment of segments) {
    if (segment.kind === 'pit') {
      zones.push({
        ...rectView(segment.rect, 'pit', segment.liquid?.kind ?? '', 0.96),
        // This is real terrain depth, not the old presentation-only ScenePitDef.
        depth: segment.pitDepth,
      });
    } else if (Math.abs(segment.elevation - segment.baseElevation) > 1e-7) {
      zones.push(rectView(segment.rect, 'ideas', 'MOVING FLOOR', 0.12));
    }
  }
  return zones;
}

function debrisViews(session: MapSession): ViewZone[] {
  const zones: ViewZone[] = [];
  for (const debris of session.map.debris.values()) {
    if (debris.phase === 'destroyed') continue;
    zones.push({
      shape: { shape: 'circle', radius: debris.radius },
      offset: { ...debris.pos },
      color: debris.phase === 'blocking' ? 'danger' : 'ideas',
      label: 'DEBRIS',
      radius: debris.radius,
      opacity: debris.phase === 'blocking' ? 0.5 : 0.2,
      outline: true,
    });
  }
  return zones;
}

function actorKind(actor: Actor): ViewActor['kind'] {
  switch (actor.kind) {
    case 'boss': return 'boss';
    case 'elite': return 'elite';
    case 'minion': return 'minion';
    case 'hazard': return 'hazard';
    case 'deployable': return 'deployable';
    default: return 'dummy';
  }
}

function actorColor(actor: Actor): number {
  switch (actor.kind) {
    case 'boss': return 0xa855f7;
    case 'elite': return 0xf59e0b;
    case 'minion': return 0xf97316;
    case 'hazard': return 0x84cc16;
    case 'deployable': return 0x38bdf8;
    default: return 0xef4444;
  }
}

function attackViews(session: MapSession): ViewZone[] {
  const zones: ViewZone[] = [];
  for (const controller of session.aiControllers.values()) {
    const actor = session.world.actors.get(controller.bossId);
    if (!actor) continue;
    for (const attack of activeAttacks(controller)) {
      const pattern = session.defs.bossPatterns.tryGet(attack.patternId);
      if (!pattern) continue;
      const beats = patternBeats(pattern);
      const beat = beats[Math.max(0, Math.min(beats.length - 1, attack.stageIndex))];
      if (!beat || (attack.stage !== 'telegraph' && attack.stage !== 'active')) continue;
      const progress = attack.stage === 'telegraph'
        ? Math.min(1, Math.max(0, attack.stageElapsedMs / beat.telegraphMs))
        : 1;
      const elapsed = beatSpinElapsed(beat, attack.stage, attack.stageElapsedMs);
      for (const danger of beat.dangerAreas) {
        zones.push(toViewZone(danger, attack.origin, attack.aimDeg, 1, 'danger', attack.stage === 'active' ? 0.28 : 0.08, true, elapsed));
      }
      const growth = attack.stage === 'telegraph' ? Math.max(0.06, progress) : 1;
      const opacity = attack.stage === 'telegraph'
        ? 0.34 + 0.20 * progress + 0.04 * (0.5 + 0.5 * Math.sin(session.world.timeMs / 90))
        : 0.62;
      for (const danger of beat.dangerAreas) {
        zones.push(toViewZone(danger, attack.origin, attack.aimDeg, growth, 'danger', opacity, false, elapsed));
      }
      for (const safe of beat.safeSegments ?? []) {
        zones.push(toViewZone(safe, attack.origin, attack.aimDeg, 1, 'safe', 0.3 + 0.08 * Math.sin(session.world.timeMs / 140), true, elapsed));
      }
      for (const safe of attack.spawnedSafe ?? []) {
        zones.push(toViewZone(safe, attack.origin, 0, 1, 'safe', 0.34 + 0.08 * Math.sin(session.world.timeMs / 140), true, 0));
      }
    }
  }
  return zones;
}

function actorViews(session: MapSession): { actors: ViewActor[]; groundZones: ViewZone[] } {
  const actors: ViewActor[] = [];
  const groundZones: ViewZone[] = [];
  const ordered = [...session.world.actors.values()].sort((a, b) => {
    if (a.id === session.player.id) return -1;
    if (b.id === session.player.id) return 1;
    return a.id.localeCompare(b.id);
  });
  for (const actor of ordered) {
    if (actor.id !== session.player.id) {
      const ground = groundZoneView(actor, session.defs);
      if (ground) {
        if (actor.alive) groundZones.push(ground);
        continue;
      }
    }
    const view: ViewActor = {
      id: actor.id,
      kind: actor.id === session.player.id ? 'player' : actorKind(actor),
      x: actor.pos.x,
      y: actor.pos.y,
      half: actor.radius,
      color: actor.id === session.player.id ? 0x3b82f6 : actorColor(actor),
      alive: actor.alive,
      ...(actorStatusMetadata(
        actor,
        actor.id === session.player.id ? undefined : session.defs.actors.tryGet(actor.defId),
        session.aiControllers.get(actor.id)?.aiProfile,
      ) ?? {}),
    };
    const parts = assemblyViewParts(actor, session.defs, session.world.timeMs);
    if (parts) view.parts = parts;
    const cast = abilityCastView(actor, session.world.timeMs);
    if (cast) {
      view.cast = cast;
      view.pulse = Math.sin(cast.progress * Math.PI) * 0.35;
    }
    actors.push(view);
  }
  return { actors: actors.filter((actor) => actor.alive || actor.kind === 'player'), groundZones };
}

function pointInArea(pos: { x: number; y: number }, area: MapArea): boolean {
  if (area.shape === 'circle') return Math.hypot(pos.x - area.x, pos.y - area.y) <= area.radius;
  return Math.abs(pos.x - area.x) <= area.w / 2 && Math.abs(pos.y - area.y) <= area.h / 2;
}

function arenaView(session: MapSession): ViewState {
  const arena = activeMapArena(session)!;
  const view = fieldView(arena);
  const elite = session.activeArenaId === 'elite';
  return {
    ...view,
    labels: [
      { text: elite ? 'ELITE ARENA · NO BOSS PHASES' : 'BOSS ARENA', x: 14, y: -5, color: '#fbbf24', size: 1.1 },
      { text: 'BOSS COURT · STEP INSIDE TO ARM', x: BOSS_COURT.center.x, y: -15, color: '#fbbf24', size: 0.9 },
    ],
    hud: { ...view.hud, title: 'POLYDUNGEON' },
  };
}

export function mapSessionView(session: MapSession): ViewState {
  if (session.activeArenaId) return arenaView(session);
  const { actors, groundZones } = actorViews(session);
  const zones = [
    ...terrainViews(session.map.segments.values()),
    ...debrisViews(session),
    ...groundZones,
    ...attackViews(session),
    ...session.content.zones.map((zone) => areaView(zone.area, zoneColor(zone), zone.label, 0.16)),
  ];
  const activeZones = session.content.zones.filter((zone) => pointInArea(session.player.pos, zone.area));
  const safe = activeZones.some((zone) => zone.kind === 'safe');
  const danger = activeZones.some((zone) => zone.kind === 'damage') && !safe;
  const zoneNote = activeZones.find((zone) => zone.kind === 'safe')?.label
    ?? activeZones.at(-1)?.label
    ?? '—';
  const statuses = (session.player.components.statuses ?? [])
    .filter((status) => status.remainingMs > 0)
    .map((status) => `${status.statusId}×${status.stacks}`);
  const skills = skillsetView(session.player).map((skill) => `${skill.id}·${skill.level}`);
  const enemiesAlive = session.targets.filter((target) => target.alive).length;
  const bounds = session.content.definition.bounds;
  const labels: ViewLabel[] = session.content.labels.map((label) => ({
    text: label.text, x: label.pos.x, y: label.pos.y, color: label.color, size: label.size,
  }));
  let msg = '';
  if (safe) msg = 'SAFE CORE — damage suppressed';
  else if (danger) msg = 'DANGER — leave the red zone';
  else if (activeZones.length > 0) msg = activeZones.at(-1)!.label;
  const aiController = [...session.aiControllers.values()].find((controller) => activeAttacks(controller).length > 0);
  const aiLine = aiController
    ? `${aiController.bossId} [${aiController.aiProfile}]: ${activeAttacks(aiController)[0]?.patternId ?? 'idle'} · ${activeAttacks(aiController)[0]?.stage ?? 'idle'}`
    : '';
  const lines: Array<[string, string]> = [
    ['Map', '2.5D TEST RANGE'],
    ['Enemies', `${enemiesAlive} / ${session.targets.length}`],
    ['Player HP', formatHp(session.player.hp, session.player.maxHp)],
    ['Statuses', statuses.length ? statuses.join(' ') : '—'],
    ['Skills', skills.length ? skills.join(' ') : '—'],
    ['Zone', zoneNote],
  ];
  if (aiLine) lines.push(['AI', aiLine]);
  return {
    arena: { w: bounds.maxX - bounds.minX, h: bounds.maxY - bounds.minY },
    focus: { x: session.player.pos.x, y: session.player.pos.y },
    timeMs: session.world.timeMs,
    actors,
    projectiles: projectileViews(session.world, session.defs),
    zones,
    walls: (session.world.obstacles ?? []).map((obstacle) => ({
      minX: obstacle.minX, minY: obstacle.minY, maxX: obstacle.maxX, maxY: obstacle.maxY,
    })),
    labels,
    hud: { title: 'POLYDUNGEON', lines, msg },
  };
}
