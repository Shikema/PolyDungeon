// game/map-view.ts
// Renderer-facing view model for the replacement map. It consumes ViewState only;
// terrain and gameplay remain in the engine/session rather than in the renderer.

import type { Actor } from '../engine/sim/actor.js';
import { mapLiquidSurface, type MapRect, type MapSegmentState } from '../engine/core/map.js';
import { activeAttacks, beatSpinElapsed, patternBeats } from '../engine/sim/boss.js';
import { abilityCastView } from '../engine/sim/abilities.js';
import { skillsetView } from '../engine/sim/skillset.js';
import { assemblyViewParts } from './assembly-view.js';
import { readableActorFallbackParts } from './actor-visuals.js';
import { applyEnemyViewPresentation } from './enemy-view.js';
import { groundZoneView } from './ground-zone-view.js';
import { actorDisplayName, actorStatusMetadata, formatHp } from './actor-label.js';
import { projectileViews } from './projectile-view.js';
import { applyHeroAbilityFeedback } from './hero-ability-view.js';
import { heroAscensionVisualParts } from './content/hero-classes.js';
import { heroHudLines } from './hero-session.js';
import { playerHudModel } from './player-hud.js';
import { combatFeedbackViews } from './combat-feedback.js';
import { fieldView, toViewZone } from './field-view.js';
import { activeMapArena, hasLivingMapEnemies, type MapSession } from './map-session.js';
import { chunkCellAt, loadedChunkCells } from '../engine/sim/chunks.js';
import { getMapSegmentAt } from '../engine/sim/map.js';
import type { MapArea, MapGameplayZoneDef } from './content/map.js';
import { BOSS_COURT } from './content/field.js';
import type { ViewActor, ViewLabel, ViewState, ViewTerrainCell, ViewZone, ViewPresentationOptions } from './view-state.js';

function rectView(
  rect: MapRect,
  color: ViewZone['color'],
  label = '',
  opacity = 0.16,
  elevation?: number,
): ViewZone {
  return {
    shape: { shape: 'aabb', w: rect.maxX - rect.minX, h: rect.maxY - rect.minY },
    offset: { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 },
    color,
    label,
    radius: 0,
    opacity,
    outline: true,
    ...(elevation !== undefined && Math.abs(elevation) > 1e-7 ? { elevation } : {}),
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

function terrainViews(segments: Iterable<MapSegmentState>, includeMoving = true): ViewZone[] {
  const zones: ViewZone[] = [];
  for (const segment of segments) {
    if (segment.kind === 'pit') {
      const surfaceElevation = mapLiquidSurface(segment);
      zones.push({
        ...rectView(segment.rect, 'pit', '', 0.96),
        // This is real terrain depth, not the old presentation-only ScenePitDef.
        // Liquid metadata is presentation-only too: MapRuntime remains authoritative
        // for the liquid surface, damage and respawn rules.
        depth: segment.pitDepth,
        rimElevation: segment.elevation,
        elevation: segment.elevation,
        ...(surfaceElevation !== null && segment.liquid ? {
          liquid: {
            kind: segment.liquid.kind,
            depth: segment.liquid.depth,
            surfaceElevation,
          },
        } : {}),
      });
    } else if (includeMoving && Math.abs(segment.elevation - segment.baseElevation) > 1e-7) {
      zones.push(rectView(segment.rect, 'ideas', 'MOVING FLOOR', 0.12, segment.elevation));
    }
  }
  return zones;
}

function visibleMapSegments(session: MapSession): MapSegmentState[] {
  if (!session.chunkTerrain) return [...session.map.segments.values()];
  // View zones and terrain meshes must describe the same loaded cells. In
  // particular, an authored pit outside the camera neighbourhood must not leave
  // stale metadata or a visual island after its chunk has been unloaded.
  return loadedChunkCells(session.chunkTerrain)
    .map((cell) => session.map.segments.get(cell.id))
    .filter((segment): segment is MapSegmentState => segment !== undefined);
}

function terrainCellViews(session: MapSession): ViewTerrainCell[] | undefined {
  if (!session.chunkTerrain) return undefined;
  return loadedChunkCells(session.chunkTerrain).map((cell) => {
    const segment = session.map.segments.get(cell.id);
    if (!segment) throw new Error(`map view: missing chunk cell '${cell.id}'`);
    const surfaceElevation = mapLiquidSurface(segment);
    return {
      id: segment.id,
      chunkId: cell.chunkId,
      minX: segment.rect.minX,
      minY: segment.rect.minY,
      maxX: segment.rect.maxX,
      maxY: segment.rect.maxY,
      elevation: segment.elevation,
      baseElevation: segment.baseElevation,
      kind: segment.kind,
      pitDepth: segment.pitDepth,
      collapsed: segment.collapsed,
      ...(segment.liquid && surfaceElevation !== null ? {
        liquid: {
          kind: segment.liquid.kind,
          depth: segment.liquid.depth,
          surfaceElevation,
        },
      } : {}),
    };
  });
}

function groundElevation(session: MapSession, pos: { x: number; y: number }): number | undefined {
  const segment = getMapSegmentAt(session.map, pos);
  return segment && Math.abs(segment.elevation) > 1e-7 ? segment.elevation : undefined;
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
    case 'merchant': return 'merchant';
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
    case 'merchant': return 0xfbbf24;
    default: return 0xef4444;
  }
}

function attackViews(session: MapSession, noFlashing = false): ViewZone[] {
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
        ? 0.34 + 0.20 * progress + (noFlashing ? 0 : 0.04 * (0.5 + 0.5 * Math.sin(session.world.timeMs / 90)))
        : 0.62;
      for (const danger of beat.dangerAreas) {
        zones.push(toViewZone(danger, attack.origin, attack.aimDeg, growth, 'danger', opacity, false, elapsed));
      }
      for (const safe of beat.safeSegments ?? []) {
        const opacity = noFlashing ? 0.34 : 0.3 + 0.08 * Math.sin(session.world.timeMs / 140);
        zones.push(toViewZone(safe, attack.origin, attack.aimDeg, 1, 'safe', opacity, true, elapsed));
      }
      for (const safe of attack.spawnedSafe ?? []) {
        const opacity = noFlashing ? 0.34 : 0.34 + 0.08 * Math.sin(session.world.timeMs / 140);
        zones.push(toViewZone(safe, attack.origin, 0, 1, 'safe', opacity, true, 0));
      }
    }
  }
  return zones;
}

function runDoorViews(session: MapSession): ViewZone[] {
  if (!session.run) return [];
  const locked = session.run.lockedDoors[session.run.currentRoomId] ?? [];
  const enemiesRemain = hasLivingMapEnemies(session);
  return session.run.doors.map((door) => {
    const isLocked = locked.includes(door.id) || enemiesRemain;
    const lockLabel = enemiesRemain ? ' · ENEMIES REMAIN' : isLocked ? ' · LOCKED' : '';
    return rectView(
      door.rect,
      isLocked ? 'danger' : 'portal',
      `${door.label}${lockLabel}`,
      isLocked ? 0.12 : 0.2,
    );
  });
}

function actorViews(session: MapSession, noFlashing = false): { actors: ViewActor[]; groundMarkers: ViewActor[]; groundZones: ViewZone[] } {
  const actors: ViewActor[] = [];
  const groundMarkers: ViewActor[] = [];
  const groundZones: ViewZone[] = [];
  const ordered = [...session.world.actors.values()].sort((a, b) => {
    if (a.id === session.player.id) return -1;
    if (b.id === session.player.id) return 1;
    return a.id.localeCompare(b.id);
  });
  for (const actor of ordered) {
    const actorZ = (actor.pos as { z?: number }).z ?? 0;
    const ground = actor.id !== session.player.id ? groundZoneView(actor, session.defs) : undefined;
    if (ground && actor.alive) {
      groundZones.push({ ...ground, ...(Math.abs(actorZ) > 1e-7 ? { elevation: actorZ } : {}) });
    }
    const view: ViewActor = {
      id: actor.id,
      kind: actor.id === session.player.id ? 'player' : actorKind(actor),
      x: actor.pos.x,
      y: actor.pos.y,
      ...(Math.abs(actorZ) > 1e-7 ? { z: actorZ } : {}),
      half: actor.radius,
      color: actor.id === session.player.id ? 0x3b82f6 : actorColor(actor),
      alive: actor.alive,
      ...(ground ? { groundZone: true } : {}),
      ...(actorStatusMetadata(
        actor,
        actor.id === session.player.id ? undefined : session.defs.actors.tryGet(actor.defId),
        session.aiControllers.get(actor.id)?.aiProfile,
      ) ?? {}),
    };
    view.displayName = actor.id === session.player.id
      ? 'HERO'
      : actor.kind === 'boss' || actor.kind === 'elite'
        ? actor.defId.replace(/^field_/, '').replace(/_/g, ' ').toUpperCase()
        : actorDisplayName(actor);
    applyEnemyViewPresentation(view, actor, session.defs, {
      controller: session.aiControllers.get(actor.id),
      armed: true,
    });
    const cast = abilityCastView(actor, session.world.timeMs);
    if (cast) {
      view.cast = cast;
      view.pulse = noFlashing ? 0 : Math.sin(cast.progress * Math.PI) * 0.35;
    } else if (view.patternCast && !noFlashing) {
      view.pulse = Math.sin(view.patternCast.progress * Math.PI) * 0.25;
    }
    const parts = assemblyViewParts(actor, session.defs, noFlashing ? 0 : session.world.timeMs, {
      motion: view.motion,
      cast: view.patternCast ?? view.cast,
      noFlashing,
    });
    const fallbackParts = parts ? undefined : readableActorFallbackParts(
      actor,
      view,
      noFlashing ? 0 : session.world.timeMs,
      noFlashing,
    );
    const ascensionParts = heroAscensionVisualParts(actor);
    if (parts) view.parts = [...parts, ...(ascensionParts ?? [])];
    else if (fallbackParts || ascensionParts) {
      const completeParts = [...(fallbackParts ?? []), ...(ascensionParts ?? [])];
      view.modelParts = completeParts;
      // Legacy consumers still expect the ascension overlay in parts. Include the
      // fallback body too, so choosing parts never reduces the readable model.
      if (ascensionParts) view.parts = [...completeParts];
    }
    if (noFlashing) {
      delete view.heroFeedback;
      view.pulse = 0;
    } else {
      applyHeroAbilityFeedback(view, actor, session.world.timeMs, session.defs);
    }
    if (view.groundZone) groundMarkers.push(view);
    else actors.push(view);
  }
  return {
    actors: actors.filter((actor) => actor.alive || actor.kind === 'player'),
    groundMarkers: groundMarkers.filter((actor) => actor.alive),
    groundZones,
  };
}

function pointInArea(pos: { x: number; y: number }, area: MapArea): boolean {
  if (area.shape === 'circle') return Math.hypot(pos.x - area.x, pos.y - area.y) <= area.radius;
  return Math.abs(pos.x - area.x) <= area.w / 2 && Math.abs(pos.y - area.y) <= area.h / 2;
}

function areaCenter(area: MapArea): { x: number; y: number } {
  // Both area forms use x/y as their centre in MapGameplayZoneDef.
  return { x: area.x, y: area.y };
}

function arenaView(session: MapSession, options: ViewPresentationOptions = {}): ViewState {
  const arena = activeMapArena(session)!;
  const view = fieldView(arena, options);
  const elite = session.activeArenaId === 'elite';
  const combatFeedback = combatFeedbackViews(session);
  return {
    ...view,
    ...(combatFeedback.length ? { combatFeedback } : {}),
    labels: [
      { text: elite ? 'ELITE ARENA · NO BOSS PHASES' : 'BOSS ARENA', x: 14, y: -5, color: '#fbbf24', size: 1.1 },
      { text: 'BOSS COURT · STEP INSIDE TO ARM', x: BOSS_COURT.center.x, y: -15, color: '#fbbf24', size: 0.9 },
    ],
    hud: { ...view.hud, title: 'POLYDUNGEON', lines: [...view.hud.lines, ...heroHudLines(session)] },
  };
}

export function mapSessionView(session: MapSession, options: ViewPresentationOptions = {}): ViewState {
  const noFlashing = options.noFlashing === true;
  if (session.activeArenaId) return arenaView(session, options);
  const { actors, groundMarkers, groundZones } = actorViews(session, noFlashing);
  const visibleSegments = visibleMapSegments(session);
  const terrain = terrainCellViews(session);
  const zones = [
    ...terrainViews(visibleSegments, !session.chunkTerrain),
    ...debrisViews(session),
    ...groundZones,
    ...attackViews(session, noFlashing),
    ...runDoorViews(session),
    ...session.content.zones.map((zone) => {
      const view = areaView(zone.area, zoneColor(zone), zone.label, 0.16);
      const elevation = groundElevation(session, areaCenter(zone.area));
      return elevation === undefined ? view : { ...view, elevation };
    }),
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
  const currentCell = session.chunkTerrain
    ? chunkCellAt(session.chunkTerrain, session.map, session.player.pos)
    : undefined;
  const loadedChunks = session.chunkTerrain
    ? [...session.chunkTerrain.manager.chunks.values()].filter((chunk) => chunk.loaded).length
    : 0;
  const lines: Array<[string, string]> = [
    ['Map', session.stress ? 'DEBUG STRESS ROOM' : '2.5D CHUNK MAP'],
    ...(session.chunkTerrain ? [['Chunks', `${loadedChunks} / ${session.chunkTerrain.manager.chunks.size} · ${currentCell?.chunkId ?? '—'}`] as [string, string]] : []),
    ...(session.stress ? [['Stress', `${session.stress.actorIds.length} full-AI enemies · ${session.stress.fireEveryMs} ms cadence · ${session.stress.shotsFired} shots`] as [string, string]] : []),
    ...(session.run ? [['Run', `seed ${session.run.seed} · ${session.run.currentPresetId} · ${session.run.currentRoomId} · path ${session.run.path.length}`] as [string, string]] : []),
    ['Enemies', `${enemiesAlive} / ${session.targets.length}`],
    ['Player HP', formatHp(session.player.hp, session.player.maxHp)],
    ...heroHudLines(session),
    ['Statuses', statuses.length ? statuses.join(' ') : '—'],
    ['Skills', skills.length ? skills.join(' ') : '—'],
    ['Zone', zoneNote],
  ];
  if (aiLine) lines.push(['AI', aiLine]);
  const playerHud = playerHudModel(session, {
    bounds,
    scene: session.run ? 'room' : 'map',
    ...(session.run ? { run: session.run } : {}),
  });
  const combatFeedback = combatFeedbackViews(session);
  return {
    ...(noFlashing ? { noFlashing: true, flashing: 'no-flashing' as const } : {}),
    playerPanel: playerHud.panel,
    minimap: playerHud.minimap,
    arena: { w: bounds.maxX - bounds.minX, h: bounds.maxY - bounds.minY },
    focus: { x: session.player.pos.x, y: session.player.pos.y },
    timeMs: session.world.timeMs,
    actors,
    ...(groundMarkers.length ? { groundMarkers } : {}),
    ...(combatFeedback.length ? { combatFeedback } : {}),
    projectiles: projectileViews(session.world, session.defs),
    zones,
    ...(terrain ? { terrain } : {}),
    walls: (session.world.obstacles ?? []).map((obstacle) => ({
        minX: obstacle.minX, minY: obstacle.minY, maxX: obstacle.maxX, maxY: obstacle.maxY,
      })),
    labels,
    hud: { title: 'POLYDUNGEON', lines, msg },
  };
}
