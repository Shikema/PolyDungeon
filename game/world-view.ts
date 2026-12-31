// game/world-view.ts
// View-model adapter for the multi-scene map. Renderers still receive only ViewState.
// The legacy boss scene delegates to fieldView so its telegraphs and boss HUD remain.

import type { Actor } from '../engine/sim/actor.js';
import type { SceneArea, SceneLabelDef, ScenePitDef, ScenePortalDef, SceneZoneDef } from '../engine/core/scene.js';
import { pointInSceneArea } from '../engine/core/scene.js';
import type { WorldSceneInstance, WorldSession } from './world.js';
import { currentWorldScene } from './world.js';
import { fieldView, toViewZone } from './field-view.js';
import { activeAttacks, beatSpinElapsed, patternBeats } from '../engine/sim/boss.js';
import { BOSS_ARENA_SPAWN, BOSS_COURT } from './content/field.js';
import { abilityCastView } from '../engine/sim/abilities.js';
import { assemblyViewParts } from './assembly-view.js';
import { groundZoneView } from './ground-zone-view.js';
import { actorStatusMetadata, formatHp } from './actor-label.js';
import { projectileViews } from './projectile-view.js';
import { skillsetView } from '../engine/sim/skillset.js';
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

function pitView(pit: ScenePitDef): ViewZone {
  // Keep pits out of SceneZoneDef: scene runtime and damage/status timers therefore
  // never see them. The renderer uses `depth` only as a layered floor-style cue.
  return {
    ...areaView(pit.area, 'pit', '', 0.96),
    depth: pit.depth ?? 0.65,
  };
}

function portalView(portal: ScenePortalDef): ViewZone {
  // The purple area and destination name are enough on the map; the HUD retains
  // the explicit "Portal:" prefix when the player stands in the area.
  return areaView(portal.area, 'portal', portal.label, 0.22);
}

function labelView(label: SceneLabelDef): ViewLabel {
  return { text: label.text, x: label.pos.x, y: label.pos.y, color: label.color, size: label.size };
}

function sceneLabels(scene: WorldSceneInstance): ViewLabel[] {
  return (scene.def.labels ?? []).map(labelView);
}

/**
 * Playground scenes are small dioramas: frame their contents when entering a scene
 * instead of following the arrival portal with a close camera. The legacy boss scene
 * keeps the court fit during a fight, but also frames the court and its entrance while
 * dormant so the player can see where to step.
 */
function sceneFocusRect(scene: WorldSceneInstance, legacy?: ViewState): ViewState['focusRect'] {
  if (scene.field) {
    if (legacy?.focusRect) return legacy.focusRect;
    const padding = 4;
    const portalHalfWidth = 2;
    const minX = Math.min(
      BOSS_COURT.center.x - BOSS_COURT.w / 2,
      BOSS_ARENA_SPAWN.x - portalHalfWidth,
    ) - padding;
    const maxX = BOSS_COURT.center.x + BOSS_COURT.w / 2 + padding;
    const minY = Math.min(-BOSS_COURT.h / 2, BOSS_ARENA_SPAWN.y - portalHalfWidth) - padding;
    const maxY = BOSS_COURT.h / 2 + padding;
    return {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      w: maxX - minX,
      h: maxY - minY,
    };
  }
  const bounds = scene.def.bounds;
  return {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
    w: bounds.maxX - bounds.minX,
    h: bounds.maxY - bounds.minY,
  };
}

function sceneZones(scene: WorldSceneInstance): ViewZone[] {
  const zones: ViewZone[] = (scene.def.zones ?? []).map((zone) =>
    // Info zones are presentation-only; use explicit scene signs for their text so
    // overlapping auto-labels do not obscure the safe/danger zones.
    areaView(zone.area, zoneColor(zone), zone.kind === 'info' ? '' : zone.label, zone.kind === 'info' ? 0.1 : 0.16),
  );
  for (const pit of scene.def.pits ?? []) zones.push(pitView(pit));
  for (const portal of scene.def.portals ?? []) zones.push(portalView(portal));
  return zones;
}

function actorKind(actor: Actor): ViewActor['kind'] {
  switch (actor.kind) {
    case 'boss':
      return 'boss';
    case 'elite':
      return 'elite';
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
    case 'elite':
      return 0xf59e0b;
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

/** Render the same telegraph geometry used by the legacy field for scene-owned AI. */
function sceneAttackZones(scene: WorldSceneInstance, timeMs: number): ViewZone[] {
  const zones: ViewZone[] = [];
  for (const controller of scene.aiControllers.values()) {
    const actor = scene.world.actors.get(controller.bossId);
    if (!actor) continue;
    let recovery = false;
    for (const attack of activeAttacks(controller)) {
      const pattern = scene.defs.bossPatterns.tryGet(attack.patternId);
      if (!pattern) continue;
      const beats = patternBeats(pattern);
      const beat = beats[Math.max(0, Math.min(beats.length - 1, attack.stageIndex))];
      if (beat && (attack.stage === 'telegraph' || attack.stage === 'active')) {
        const progress = attack.stage === 'telegraph'
          ? Math.min(1, Math.max(0, attack.stageElapsedMs / beat.telegraphMs))
          : 1;
        const elapsed = beatSpinElapsed(beat, attack.stage, attack.stageElapsedMs);
        for (const danger of beat.dangerAreas) {
          zones.push(toViewZone(danger, attack.origin, attack.aimDeg, 1, 'danger', attack.stage === 'active' ? 0.28 : 0.08, true, elapsed));
        }
        const growth = attack.stage === 'telegraph' ? Math.max(0.06, progress) : 1;
        const opacity = attack.stage === 'telegraph'
          ? 0.34 + 0.20 * progress + 0.04 * (0.5 + 0.5 * Math.sin(timeMs / 90))
          : 0.62;
        for (const danger of beat.dangerAreas) {
          zones.push(toViewZone(danger, attack.origin, attack.aimDeg, growth, 'danger', opacity, false, elapsed));
        }
        for (const safe of beat.safeSegments ?? []) {
          zones.push(toViewZone(safe, attack.origin, attack.aimDeg, 1, 'safe', 0.3 + 0.08 * Math.sin(timeMs / 140), true, elapsed));
        }
        for (const safe of attack.spawnedSafe ?? []) {
          zones.push(toViewZone(safe, attack.origin, 0, 1, 'safe', 0.34 + 0.08 * Math.sin(timeMs / 140), true, 0));
        }
      } else if (attack.stage === 'recovery') {
        recovery = true;
      }
    }
    if (recovery) {
      const radius = actor.radius * 2.4;
      zones.push({
        shape: { shape: 'circle', radius },
        offset: { ...actor.pos },
        color: 'safe',
        radius,
        opacity: 0.16,
      });
    }
  }
  return zones;
}

function sceneAiReadout(scene: WorldSceneInstance): string {
  const controllers = [...scene.aiControllers.values()].filter((controller) => scene.world.actors.has(controller.bossId));
  const controller = controllers.find((candidate) => activeAttacks(candidate).length > 0) ?? controllers.at(-1);
  if (!controller) return '';
  const attack = activeAttacks(controller)[0] ?? null;
  const decision = controller.lastDecision;
  const liveDecision = decision && attack && decision.patternId === attack.patternId ? decision : null;
  const patternId = attack?.patternId ?? decision?.patternId ?? 'idle';
  const stage = attack?.stage ?? 'idle';
  const chain = liveDecision?.viaChain === true ? ' · chain' : '';
  const intent = liveDecision?.intent ? ` · ${liveDecision.intent}` : '';
  return `${controller.bossId} [${controller.aiProfile}]: ${patternId} · ${stage}${chain}${intent}`;
}

export function worldSessionView(s: WorldSession): ViewState {
  const scene = currentWorldScene(s);
  const loadedChunks = [...scene.chunks.chunks.values()].filter((chunk) => chunk.loaded).length;
  const chunkLine: [string, string] = ['Chunks', `${loadedChunks} / ${scene.chunks.chunks.size}`];

  if (scene.field) {
    const legacy = fieldView(scene.field);
    return {
      ...legacy,
      focusRect: sceneFocusRect(scene, legacy),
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
      ...(actorStatusMetadata(s.player) ?? {}),
    },
  ];
  // Chunk loading keeps distant actors in `suspendedActors` so their state and
  // scene identity survive. They are not simulated, but the playground view still
  // shows the complete diorama; the live world takes precedence for duplicate IDs.
  const visibleActors = new Map(scene.suspendedActors);
  for (const actor of s.world.actors.values()) visibleActors.set(actor.id, actor);
  const groundZones: ViewZone[] = [];
  for (const actor of visibleActors.values()) {
    if (actor.id === s.player.id) continue;
    const groundZone = groundZoneView(actor, scene.defs);
    if (groundZone) {
      if (actor.alive) groundZones.push(groundZone);
      continue;
    }
    actors.push({
      id: actor.id,
      kind: actorKind(actor),
      x: actor.pos.x,
      y: actor.pos.y,
      half: actor.radius,
      color: actorColor(actor),
      alive: actor.alive,
      ...(actorStatusMetadata(
        actor,
        scene.defs.actors.tryGet(actor.defId),
        scene.aiControllers.get(actor.id)?.aiProfile,
      ) ?? {}),
    });
  }
  // Dead enemies remain in world/target state for persistence and combat bookkeeping,
  // but are not rendered as gray miniatures. A dead player stays visible to the death
  // overlay and does not disappear from the scene.
  const renderActors = actors.filter((actor) => actor.alive || actor.kind === 'player');
  for (const viewActor of renderActors) {
    const actor = visibleActors.get(viewActor.id);
    if (!actor) continue;
    const parts = assemblyViewParts(actor, scene.defs, s.world.timeMs);
    if (parts) viewActor.parts = parts;
    const cast = abilityCastView(actor, s.world.timeMs);
    if (!cast) continue;
    viewActor.cast = cast;
    viewActor.pulse = Math.sin(cast.progress * Math.PI) * 0.35;
  }

  const zones = [...groundZones, ...sceneAttackZones(scene, s.world.timeMs), ...sceneZones(scene)];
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
  const ownedSkills = skillsetView(s.player).map((skill) => `${skill.id}·${skill.level}${skill.origin === 'synergy' ? '·syn' : ''}`);
  let msg = '';
  // The hub title and portal signs already provide the instruction. Keeping a
  // duplicate bottom message would collide with the scene title in the fitted view.
  if (scene.def.id === 'hub') msg = '';
  else if (scene.def.id === 'trial' && safe) msg = 'SAFE CORE — damage suppressed';
  else if (scene.def.id === 'trial' && danger) msg = 'DANGER — leave the red zone';
  else if (activeZones.length > 0) msg = activeZones[activeZones.length - 1].label;

  const lines: Array<[string, string]> = [
    ['Scene', scene.def.label],
    ['Enemies', `${enemiesAlive} / ${s.targets.length}`],
    ['Player HP', formatHp(s.player.hp, s.player.maxHp)],
    ['Statuses', statuses.length ? statuses.join(' ') : '—'],
    ['Skills', ownedSkills.length ? ownedSkills.join(' ') : '—'],
    ['Zone', zoneNote],
    chunkLine,
  ];
  const aiLine = sceneAiReadout(scene);
  if (aiLine) lines.push(['AI', aiLine]);

  return {
    arena: {
      w: scene.def.bounds.maxX - scene.def.bounds.minX,
      h: scene.def.bounds.maxY - scene.def.bounds.minY,
    },
    focus: { x: s.player.pos.x, y: s.player.pos.y },
    focusRect: sceneFocusRect(scene),
    timeMs: s.world.timeMs,
    actors: renderActors,
    projectiles: projectileViews(s.world, scene.defs),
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
