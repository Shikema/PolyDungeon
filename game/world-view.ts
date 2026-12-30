// game/world-view.ts
// View-model adapter for the multi-scene map. Renderers still receive only ViewState.
// The legacy boss scene delegates to fieldView so its telegraphs and boss HUD remain.

import type { Actor } from '../engine/sim/actor.js';
import type { SceneArea, SceneLabelDef, ScenePortalDef, SceneZoneDef } from '../engine/core/scene.js';
import { pointInSceneArea } from '../engine/core/scene.js';
import type { WorldSceneInstance, WorldSession } from './world.js';
import { currentWorldScene } from './world.js';
import { fieldView } from './field-view.js';
import { abilityCastView } from '../engine/sim/abilities.js';
import { cloneEnemyAssembly } from '../engine/core/assembly.js';
import type { ViewActor, ViewLabel, ViewState, ViewZone } from './view-state.js';

function areaView(area: SceneArea, color: ViewZone['color'], label: string, opacity: number): ViewZone {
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
  return {
    shape: { shape: 'aabb', w: area.w, h: area.h },
    offset: { x: area.x, y: area.y },
    color,
    label,
    radius: 0,
    opacity,
    outline: true,
  };
}

function zoneColor(zone: SceneZoneDef): ViewZone['color'] {
  if (zone.kind === 'safe') return 'safe';
  if (zone.kind === 'damage') return 'danger';
  if (zone.kind === 'status') return zone.statusId === 'chilled' ? 'status-slow' : 'status-burn';
  return 'ideas';
}

function portalView(portal: ScenePortalDef): ViewZone {
  return areaView(portal.area, 'portal', `Portal: ${portal.label}`, 0.22);
}

function labelView(label: SceneLabelDef): ViewLabel {
  return { text: label.text, x: label.pos.x, y: label.pos.y, color: label.color, size: label.size };
}

function sceneLabels(scene: WorldSceneInstance): ViewLabel[] {
  return (scene.def.labels ?? []).map(labelView);
}

function sceneZones(scene: WorldSceneInstance): ViewZone[] {
  const zones: ViewZone[] = (scene.def.zones ?? []).map((zone) =>
    areaView(zone.area, zoneColor(zone), zone.label, zone.kind === 'info' ? 0.1 : 0.16),
  );
  for (const portal of scene.def.portals ?? []) zones.push(portalView(portal));
  return zones;
}

function actorKind(actor: Actor): ViewActor['kind'] {
  switch (actor.kind) {
    case 'boss':
      return 'boss';
    case 'minion':
      return 'minion';
    case 'hazard':
      return 'hazard';
    case 'deployable':
      return 'deployable';
    default:
      return 'dummy';
  }
}

function actorColor(actor: Actor): number {
  switch (actor.kind) {
    case 'boss':
      return 0xa855f7;
    case 'minion':
      return 0xf97316;
    case 'hazard':
      return 0x84cc16;
    case 'deployable':
      return 0x38bdf8;
    default:
      return 0xef4444;
  }
}

export function worldSessionView(s: WorldSession): ViewState {
  const scene = currentWorldScene(s);
  const loadedChunks = [...scene.chunks.chunks.values()].filter((chunk) => chunk.loaded).length;
  const chunkLine: [string, string] = ['Chunks', `${loadedChunks} / ${scene.chunks.chunks.size}`];

  if (scene.field) {
    const legacy = fieldView(scene.field);
    return {
      ...legacy,
      zones: [...legacy.zones, ...sceneZones(scene)],
      labels: [...(legacy.labels ?? []), ...sceneLabels(scene)],
      hud: {
        ...legacy.hud,
        title: 'POLYDUNGEON',
        lines: [['Scene', scene.def.label], ...legacy.hud.lines, chunkLine],
      },
    };
  }

  const actors: ViewActor[] = [
    {
      id: s.player.id,
      kind: 'player',
      x: s.player.pos.x,
      y: s.player.pos.y,
      half: s.player.radius,
      color: 0x3b82f6,
      alive: s.player.alive,
    },
  ];
  for (const actor of s.world.actors.values()) {
    if (actor.id === s.player.id) continue;
    actors.push({
      id: actor.id,
      kind: actorKind(actor),
      x: actor.pos.x,
      y: actor.pos.y,
      half: actor.radius,
      color: actorColor(actor),
      alive: actor.alive,
    });
  }
  for (const viewActor of actors) {
    const actor = s.world.actors.get(viewActor.id);
    if (!actor) continue;
    const assembly = scene.defs.actors.tryGet(actor.defId)?.assembly;
    if (assembly) viewActor.parts = cloneEnemyAssembly(assembly).parts;
    const cast = abilityCastView(actor, s.world.timeMs);
    if (!cast) continue;
    viewActor.cast = cast;
    viewActor.pulse = Math.sin(cast.progress * Math.PI) * 0.35;
  }

  const zones = sceneZones(scene);
  const activeZones = (scene.def.zones ?? []).filter((zone) => pointInSceneArea(s.player.pos, zone.area));
  const activePortal = (scene.def.portals ?? []).find((portal) => pointInSceneArea(s.player.pos, portal.area));
  const safe = activeZones.some((zone) => zone.kind === 'safe');
  const danger = activeZones.some((zone) => zone.kind === 'damage');
  const zoneNote = activeZones.find((zone) => zone.kind === 'safe')?.label
    ?? activeZones[activeZones.length - 1]?.label
    ?? (activePortal ? `Portal: ${activePortal.label}` : '—');

  const statuses = (s.player.components.statuses ?? [])
    .filter((status) => status.remainingMs > 0)
    .map((status) => `${status.statusId}×${status.stacks}`);
  const enemiesAlive = s.targets.filter((target) => target.alive).length;
  let msg = '';
  if (scene.def.id === 'hub') msg = 'Choose a portal: training, crossfire, or the legacy boss arena.';
  else if (scene.def.id === 'trial' && safe) msg = 'SAFE CORE — damage suppressed';
  else if (scene.def.id === 'trial' && danger) msg = 'DANGER — leave the red zone';
  else if (activeZones.length > 0) msg = activeZones[activeZones.length - 1].label;

  const lines: Array<[string, string]> = [
    ['Scene', scene.def.label],
    ['Enemies', `${enemiesAlive} / ${s.targets.length}`],
    ['Player HP', `${Math.max(0, Math.round(s.player.hp))}`],
    ['Statuses', statuses.length ? statuses.join(' ') : '—'],
    ['Zone', zoneNote],
    chunkLine,
  ];

  return {
    arena: {
      w: scene.def.bounds.maxX - scene.def.bounds.minX,
      h: scene.def.bounds.maxY - scene.def.bounds.minY,
    },
    focus: { x: s.player.pos.x, y: s.player.pos.y },
    timeMs: s.world.timeMs,
    actors,
    zones,
    walls: (s.world.obstacles ?? []).map((obstacle) => ({
      minX: obstacle.minX,
      minY: obstacle.minY,
      maxX: obstacle.maxX,
      maxY: obstacle.maxY,
    })),
    labels: sceneLabels(scene),
    hud: { title: 'POLYDUNGEON', lines, msg },
  };
}
