// game/field-view.ts
// View model for the main map. The renderer consumes ONLY ViewState, so it never
// depends on the concrete map. All fuzzy geometry (aim rotation, telegraph growth)
// is resolved here into world-space zones.

import { bossStage, isPhaseTransition, activeAttacks, patternBeats, zoneRotationAt, beatSpinElapsed } from '../engine/sim/boss.js';
import { abilityCastView } from '../engine/sim/abilities.js';
import { assemblyViewParts } from './assembly-view.js';
import { readableActorFallbackParts } from './actor-visuals.js';
import { applyEnemyViewPresentation } from './enemy-view.js';
import { groundZoneView } from './ground-zone-view.js';
import { actorDisplayName, actorStatusMetadata, formatHp } from './actor-label.js';
import { projectileViews } from './projectile-view.js';
import { applyHeroAbilityFeedback } from './hero-ability-view.js';
import { heroAscensionVisualParts } from './content/hero-classes.js';
import { playerHudModel } from './player-hud.js';
import { skillsetView } from '../engine/sim/skillset.js';
import type { ZoneShape, BossPatternDef } from '../engine/core/definitions.js';
import type { FieldSession } from './field.js';
import type { ViewState, ViewZone, ViewActor, ViewWall, ViewPresentationOptions } from './view-state.js';
import { FIELD_ARENA, BOSS_COURT, inRect } from './content/field.js';

/** Rotate a local-frame vector by `deg` degrees (positive = +x toward +y). */
function rotate(v: { x: number; y: number }, deg: number): { x: number; y: number } {
  if (deg === 0) return v;
  const a = (deg * Math.PI) / 180;
  const cs = Math.cos(a);
  const sn = Math.sin(a);
  return { x: v.x * cs - v.y * sn, y: v.x * sn + v.y * cs };
}

/**
 * Convert a pattern zone to a world-space ViewZone.
 * The zone's `offset` is in the attack's local frame; the whole attack is rotated by
 * `aimDeg` around `origin`. `growth` (0..1) expands the shape from the origin during
 * telegraphs: for circles the current `radius` shrinks; other shapes carry a uniform
 * `scale` and a proportionally scaled local offset, so a lane grows out of the boss.
 */
export function toViewZone(
  zone: ZoneShape,
  origin: { x: number; y: number },
  aimDeg: number,
  growth: number,
  color: ViewZone['color'],
  opacity: number,
  outline = true,
  elapsedMs = 0,
): ViewZone {
  // Spin: rotating zones (bar/cross with spinDegPerSec) are rotated by the beat's
  // elapsed telegraph time, so the renderer simply draws rotationDeg.
  const totalRot = zoneRotationAt(zone, elapsedMs, aimDeg);
  const local = { x: zone.offset?.x ?? 0, y: zone.offset?.y ?? 0 };
  const g = Math.max(0.05, Math.min(1, growth));
  // Local offset grows with the shape (circles keep a centered offset scaled by growth).
  const grownLocal = rotate({ x: local.x * g, y: local.y * g }, totalRot);
  const worldCenter = { x: origin.x + grownLocal.x, y: origin.y + grownLocal.y };

  if (zone.shape === 'circle') {
    const full = zone.radius;
    return {
      shape: { shape: 'circle', radius: full },
      offset: worldCenter,
      color,
      radius: Math.max(0.35, full * g),
      outline,
      opacity,
    };
  }
  if (zone.shape === 'ring') {
    // A donut fills RADIALLY: the inner hole stays safe and fixed while the filled
    // band grows outward from innerRadius to outerRadius.
    const outer = zone.innerRadius + (zone.outerRadius - zone.innerRadius) * g;
    return {
      shape: { shape: 'ring', innerRadius: zone.innerRadius, outerRadius: outer, rotationDeg: totalRot },
      offset: worldCenter,
      color,
      radius: 0,
      outline,
      opacity,
    };
  }
  return {
    shape: { ...zone, offset: undefined, rotationDeg: totalRot },
    offset: worldCenter,
    color,
    radius: 0,
    scale: g,
    outline,
    opacity,
  };
}

export function fieldView(s: FieldSession, options: ViewPresentationOptions = {}): ViewState {
  const t = s.world.timeMs;
  const noFlashing = options.noFlashing === true;
  // Freeze procedural character motion as well as pulse/opacity effects. The
  // simulation clock and all gameplay timing remain untouched.
  const animationTime = noFlashing ? 0 : t;
  const actors: ViewActor[] = [];
  const groundMarkers: ViewActor[] = [];
  const groundZones: ViewZone[] = [];
  const groundZoneIds = new Set<string>();

  actors.push({
    id: 'player',
    kind: 'player',
    x: s.player.pos.x,
    y: s.player.pos.y,
    half: 0.5,
    color: 0x3b82f6,
    alive: s.player.alive,
    ...(actorStatusMetadata(s.player) ?? {}),
  });

  for (const d of s.targets) {
    if (d === s.boss) continue;
    const groundZone = groundZoneView(d, s.defs);
    if (groundZone) {
      if (d.alive && !groundZoneIds.has(d.id)) {
        groundZones.push(groundZone);
        groundZoneIds.add(d.id);
      }
      const groundKind: ViewActor['kind'] = d.kind === 'hazard'
        ? 'hazard'
        : d.kind === 'deployable'
          ? 'deployable'
          : d.kind === 'minion' ? 'minion' : 'dummy';
      groundMarkers.push({
        id: d.id,
        kind: groundKind,
        x: d.pos.x,
        y: d.pos.y,
        half: d.radius,
        color: 0x94a3b8,
        alive: d.alive,
        groundZone: true,
        ...(actorStatusMetadata(d, s.defs.actors.tryGet(d.defId)) ?? {}),
      });
      continue;
    }
    actors.push({
      id: d.id,
      kind: 'dummy',
      x: d.pos.x,
      y: d.pos.y,
      half: d.radius,
      color: 0x94a3b8,
      alive: d.alive,
      ...(actorStatusMetadata(d, s.defs.actors.tryGet(d.defId)) ?? {}),
    });
  }

  // Summons (minions / hazards / deployables) — visible parts of the fight.
  if (s.world.summons) {
    for (const inst of s.world.summons.byId.values()) {
      const a = s.world.actors.get(inst.id);
      if (!a) continue;
      const groundZone = groundZoneView(a, s.defs);
      const color =
        inst.defId === 'spike_trap'
          ? 0x94a3b8
          : inst.defId === 'lava_pool'
            ? 0xef4444
            : inst.kind === 'minion'
              ? 0xf97316
              : inst.kind === 'hazard'
                ? 0x84cc16
                : 0x38bdf8;
      if (groundZone) {
        if (a.alive && !groundZoneIds.has(a.id)) {
          groundZones.push(groundZone);
          groundZoneIds.add(a.id);
        }
        groundMarkers.push({
          id: a.id,
          kind: inst.kind,
          x: a.pos.x,
          y: a.pos.y,
          half: a.radius,
          color,
          alive: a.alive,
          groundZone: true,
          ...(actorStatusMetadata(a, s.defs.actors.tryGet(a.defId)) ?? {}),
        });
        continue;
      }
      actors.push({
        id: a.id,
        kind: inst.kind,
        x: a.pos.x,
        y: a.pos.y,
        half: a.radius,
        color,
        alive: a.alive,
        ...(actorStatusMetadata(a, s.defs.actors.tryGet(a.defId)) ?? {}),
      });
    }
  }

  const stage = bossStage(s.ctl);
  const elite = s.boss.kind === 'elite';
  let bossColor = elite ? 0xf59e0b : 0xa855f7;
  const phaseShift = isPhaseTransition(s.ctl);
  if (!s.fight.armed) bossColor = elite ? 0x8a6d3b : 0x6d5a8f; // dormant: dimmed
  else if (phaseShift) bossColor = 0x38bdf8; // cyan: phase shift
  else if (s.boss.invulnerable === true) bossColor = 0xfbbf24; // golden: casting, untouchable
  else if (stage === 'recovery') bossColor = 0x22c55e;
  else if (stage === 'active') bossColor = 0xef4444;
  actors.push({
    id: s.boss.id,
    kind: elite ? 'elite' : 'boss',
    x: s.boss.pos.x,
    y: s.boss.pos.y,
    half: s.boss.radius,
    color: bossColor,
    alive: s.boss.alive,
    ...(actorStatusMetadata(s.boss, s.defs.actors.tryGet(s.boss.defId), s.ctl.aiProfile) ?? {}),
  });

  // Keep legacy name metadata unchanged; world overlays use a separate display name.
  for (const viewActor of [...actors, ...groundMarkers]) {
    const actor = s.world.actors.get(viewActor.id);
    if (!actor) continue;
    viewActor.displayName = actor.id === s.player.id
      ? 'HERO'
      : actor.kind === 'boss' || actor.kind === 'elite'
        ? actor.defId.replace(/^field_/, '').replace(/_/g, ' ').toUpperCase()
        : actorDisplayName(actor);
  }

  // Keep dead actors in the simulation for scene state and save data, but do not
  // turn every corpse into a permanent gray miniature in the rendered view.
  const renderActors = actors.filter((actor) => actor.alive || actor.kind === 'player');
  const renderGroundMarkers = [...new Map(
    groundMarkers.filter((actor) => actor.alive).map((actor) => [actor.id, actor] as const),
  ).values()];

  // Ability casts are presentation data, not a renderer dependency. The optional
  // animationId is folded into the actor state and can later drive a real rig.
  for (const viewActor of [...renderActors, ...renderGroundMarkers]) {
    const actor = s.world.actors.get(viewActor.id);
    if (!actor) continue;
    applyEnemyViewPresentation(viewActor, actor, s.defs, {
      controller: s.ctl.bossId === actor.id ? s.ctl : undefined,
      armed: s.fight.armed,
    });
    const cast = abilityCastView(actor, t);
    if (cast) {
      viewActor.cast = cast;
      viewActor.pulse = noFlashing ? 0 : Math.sin(cast.progress * Math.PI) * 0.35;
    } else if (viewActor.patternCast && !noFlashing) {
      viewActor.pulse = Math.sin(viewActor.patternCast.progress * Math.PI) * 0.25;
    }
    const parts = assemblyViewParts(actor, s.defs, animationTime, {
      motion: viewActor.motion,
      cast: viewActor.patternCast ?? viewActor.cast,
      noFlashing,
    });
    const fallbackParts = parts ? undefined : readableActorFallbackParts(actor, viewActor, animationTime, noFlashing);
    const ascensionParts = heroAscensionVisualParts(actor);
    if (parts) viewActor.parts = [...parts, ...(ascensionParts ?? [])];
    else if (fallbackParts || ascensionParts) {
      const completeParts = [...(fallbackParts ?? []), ...(ascensionParts ?? [])];
      viewActor.modelParts = completeParts;
      if (ascensionParts) viewActor.parts = [...completeParts];
    }
    if (noFlashing) {
      delete viewActor.heroFeedback;
      viewActor.pulse = 0;
    } else {
      applyHeroAbilityFeedback(viewActor, actor, t, s.defs);
    }
  }

  const zones: ViewZone[] = [...groundZones];

  // Static field zones (test sites): thin colored frames with labels.
  for (const z of s.zones) {
    const shape: ZoneShape = { shape: 'aabb', w: z.rect.w, h: z.rect.h };
    const offset = { x: z.rect.x, y: z.rect.y };
    if (z.kind === 'status' && z.statusId === 'chilled') zones.push({ shape, offset, color: 'status-slow', radius: 0, opacity: 0.16, label: z.label });
    else if (z.kind === 'status') zones.push({ shape, offset, color: 'status-burn', radius: 0, opacity: 0.16, label: z.label });
    else if (z.kind === 'ideas') zones.push({ shape, offset, color: 'ideas', radius: 0, opacity: 0.12, label: z.label });
    else if (z.kind === 'dummies') zones.push({ shape, offset, color: 'ideas', radius: 0, opacity: 0.1, label: z.label });
  }

  // Attack zones — only while the fight is armed (the boss ticks only then).
  // MMO convention: the FULL footprint of the attack is outlined from the first frame
  // of the cast (so you know where it lands), while the bright fill inside it grows
  // with the cast progress and reaches full size exactly at detonation.
  const atk = s.fight.armed ? s.ctl.attack : null;
  const bgAtk = s.fight.armed ? s.ctl.backgroundAttack : null;
  // Both slots draw their telegraphs (main first, then the background threat).
  let anyRecovery = false;
  for (const a of s.fight.armed ? activeAttacks(s.ctl) : []) {
    const pattern: BossPatternDef = s.defs.bossPatterns.get(a.patternId);
    const beats = patternBeats(pattern);
    const beat = beats[Math.max(0, Math.min(beats.length - 1, a.stageIndex))];
    const o = a.origin;
    if (beat && (a.stage === 'telegraph' || a.stage === 'active')) {
      const progress =
        a.stage === 'telegraph' ? Math.min(1, Math.max(0, a.stageElapsedMs / beat.telegraphMs)) : 1;
      // Rotation time: charge-spin beats turn during the telegraph and freeze at the
      // telegraph-end angle when detonating; persistent spin beats (`spinDuring:
      // 'active'`) charge still and rotate LIVE through the active window.
      const elapsed = beatSpinElapsed(beat, a.stage, a.stageElapsedMs);
      // 1) Footprint: full-size outline + faint fill — visible from the first frame.
      // Composite beats draw every danger area; the simulation still hits only once.
      for (const danger of beat.dangerAreas) {
        zones.push(toViewZone(danger, o, a.aimDeg, 1, 'danger', a.stage === 'active' ? 0.28 : 0.08, true, elapsed));
      }
      // 2) Filling core: bright fill that GROWS with the cast (no extra outline).
      const fillGrowth = a.stage === 'telegraph' ? Math.max(0.06, progress) : 1;
      const fillOpacity = a.stage === 'telegraph'
        ? 0.34 + 0.20 * progress + (noFlashing ? 0 : 0.04 * (0.5 + 0.5 * Math.sin(t / 90)))
        : 0.62;
      for (const danger of beat.dangerAreas) {
        zones.push(toViewZone(danger, o, a.aimDeg, fillGrowth, 'danger', fillOpacity, false, elapsed));
      }
      for (const safe of beat.safeSegments ?? []) {
        const opacity = noFlashing ? 0.34 : 0.3 + 0.08 * Math.sin(t / 140);
        zones.push(toViewZone(safe, o, a.aimDeg, 1, 'safe', opacity, true, elapsed));
      }
      // Random safe circle spawned near the player (safeSpawn rule): origin-relative,
      // not aim-rotated. Full size immediately at beat entry.
      for (const safe of a.spawnedSafe ?? []) {
        const opacity = noFlashing ? 0.34 : 0.34 + 0.08 * Math.sin(t / 140);
        zones.push(toViewZone(safe, o, 0, 1, 'safe', opacity, true, 0));
      }
    } else if (a.stage === 'recovery') {
      anyRecovery = true;
    }
  }
  if (anyRecovery) {
    const r = s.boss.radius * 2.4;
    zones.push({ shape: { shape: 'circle', radius: r }, offset: { x: s.boss.pos.x, y: s.boss.pos.y }, color: 'safe', radius: r, opacity: 0.16 });
  }

  // Active pulls (hooks/drags): draw the tether from the caster to the dragged actor
  // as a thin 'link' line zone (no gameplay meaning for the renderer beyond the color).
  if (s.world.pulls && s.world.pulls.length > 0) {
    for (const p of s.world.pulls) {
      const src = s.world.actors.get(p.sourceId);
      const dst = s.world.actors.get(p.targetId);
      if (!src || !dst) continue;
      const dx = dst.pos.x - src.pos.x;
      const dy = dst.pos.y - src.pos.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.05) continue;
      zones.push({
        shape: { shape: 'line', length: len, width: 0.35, rotationDeg: (Math.atan2(dy, dx) * 180) / Math.PI },
        offset: { x: src.pos.x, y: src.pos.y },
        color: 'link',
        radius: 0,
        opacity: 0.8,
      });
    }
  }

  // Walls (static obstacles of the court).
  const walls: ViewWall[] = (s.world.obstacles ?? []).map((o) => ({ minX: o.minX, minY: o.minY, maxX: o.maxX, maxY: o.maxY }));
  // Shrunken phase-3 arena (Q5): fiery floor tint outside the safe rectangle.
  // ViewZone.offset is the world-space center, not the rectangle's top-left corner.
  if (s.boss.kind === 'boss' && s.ctl.current === 'phase_3' && s.fight.lavaLaid) {
    zones.push({
      shape: { shape: 'aabb', w: BOSS_COURT.w, h: BOSS_COURT.h },
      offset: { ...BOSS_COURT.center },
      color: 'status-burn',
      radius: 0,
      opacity: 0.18,
    });
  }

  // HUD
  const pStatuses = s.player.components.statuses ?? [];
  const statusNames = pStatuses.filter((x) => x.remainingMs > 0).map((x) => `${x.statusId}×${x.stacks}`);
  const ownedSkills = skillsetView(s.player).map((skill) => `${skill.id}·${skill.level}${skill.origin === 'synergy' ? '·syn' : ''}`);
  const dummies = s.targets.filter((d) => d !== s.boss);
  const dummyAlive = dummies.filter((d) => d.alive).length;

  // The cue text belongs to the CURRENT telegraph only (content `hint`), or to the
  // punish window. Dormant boss → no text at all.
  // One cue line: the MAIN cast's text wins; the background threat's hint shows only
  // when the main slot has no cue of its own (its telegraph still draws on the floor).
  const cueOf = (a: NonNullable<typeof atk>): string => {
    if (a.stage === 'telegraph') {
      const pattern = s.defs.bossPatterns.get(a.patternId);
      const beats = patternBeats(pattern);
      const beat = beats[Math.max(0, Math.min(beats.length - 1, a.stageIndex))];
      return beat?.hint ?? pattern.hint ?? '';
    }
    if (a.stage === 'active') {
      const pattern = s.defs.bossPatterns.get(a.patternId);
      const b = patternBeats(pattern)[Math.max(0, Math.min(patternBeats(pattern).length - 1, a.stageIndex))];
      return b?.damageTickMs !== undefined ? (b?.hint ?? pattern.hint ?? '') : '';
    }
    return 'PUNISH WINDOW — attack!';
  };
  let msg = '';
  if (phaseShift) {
    msg = 'PHASE SHIFT — boss invulnerable!';
  } else if (atk) {
    msg = cueOf(atk) || (bgAtk ? cueOf(bgAtk) : '');
  } else if (bgAtk) {
    msg = cueOf(bgAtk);
  }

  let zoneNote = '';
  for (const z of s.zones) {
    if (inRect(s.player.pos.x, s.player.pos.y, z.rect)) zoneNote = z.label;
  }

  const summonCount = s.world.summons ? s.world.summons.byId.size : 0;
  // AI readout: prefer the live cast so the player can see what the boss is doing
  // now, not only the last pattern it chose. The last decision supplies intent/chain
  // context when it belongs to that same cast; forced debug casts simply have none.
  const dec = s.ctl.lastDecision ?? null;
  const liveAttack = atk ?? bgAtk;
  const liveDecision = dec && liveAttack && dec.patternId === liveAttack.patternId ? dec : null;
  const intentPart = liveDecision?.intent && liveDecision.intent !== liveDecision.patternId
    ? ` · ${liveDecision.intent}`
    : '';
  const chainPart = liveDecision?.viaChain === true ? ' · chain' : '';
  const slotPart = liveAttack === bgAtk && liveAttack !== null ? ' · background' : '';
  const aiLine = liveAttack
    ? `${liveAttack.patternId} · ${liveAttack.stage}${slotPart}${intentPart}${chainPart}`
    : phaseShift
      ? `phase shift → ${s.ctl.transition?.to ?? '…'}`
      : s.fight.armed
        ? 'idle · choosing'
        : '—';
  const fightLine = !s.boss.alive
    ? 'defeated'
    : s.fight.armed
      ? `engaged (${elite ? 'elite · no boss phases' : s.ctl.current})${phaseShift ? ' · phase shift' : s.boss.invulnerable === true ? ' · invulnerable' : ''}${summonCount > 0 ? ` · adds ${summonCount}` : ''}${bgAtk ? ` · bg ${bgAtk.patternId}` : ''}${s.fight.modifierLabel ? ` · ${s.fight.modifierLabel}` : ''}`
      : 'dormant';
  // While the fight is armed, request the whole court (with a small margin) on wide
  // screens: the safe circle of the enrage can be far from the player. The 3D portrait
  // renderer uses its follow fallback there rather than shrinking the player to fit it.
  const m = 1.6;
  const focusRect = s.fight.armed
    ? { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y, w: BOSS_COURT.w + m * 2, h: BOSS_COURT.h + m * 2 }
    : undefined;
  const playerHud = playerHudModel(s, {
    bounds: FIELD_ARENA,
    scene: 'arena',
    objective: !s.boss.alive
      ? 'Arena clear'
      : s.fight.armed
        ? `Defeat the ${s.boss.kind === 'elite' ? 'elite' : 'boss'}`
        : `Enter the ${s.boss.kind === 'elite' ? 'elite' : 'boss'} court`,
  });
  return {
    ...(noFlashing ? { noFlashing: true, flashing: 'no-flashing' as const } : {}),
    playerPanel: playerHud.panel,
    minimap: playerHud.minimap,
    arena: { w: FIELD_ARENA.maxX - FIELD_ARENA.minX, h: FIELD_ARENA.maxY - FIELD_ARENA.minY },
    focus: { x: s.player.pos.x, y: s.player.pos.y },
    focusRect,
    timeMs: t,
    actors: renderActors,
    ...(renderGroundMarkers.length ? { groundMarkers: renderGroundMarkers } : {}),
    projectiles: projectileViews(s.world, s.defs),
    zones,
    walls,
    hud: {
      title: 'TEST FIELD',
      lines: [
        ['Dummies alive', `${dummyAlive} / ${dummies.length}`],
        [elite ? 'Elite' : 'Boss', `${fightLine} · ${formatHp(s.boss.hp, s.boss.maxHp)}`],
        ['Player HP', formatHp(s.player.hp, s.player.maxHp)],
        ['Statuses', statusNames.length ? statusNames.join(' ') : '—'],
        ['Skills', ownedSkills.length ? ownedSkills.join(' ') : '—'],
        ['AI', s.fight.armed ? aiLine : '—'],
        ['Zone', zoneNote || '—'],
      ],
      msg,
    },
  };
}
