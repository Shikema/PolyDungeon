// game/render/renderer2d.ts
// Alternate Canvas2D adapter — top-down flat view driven by the same ViewState as the
// 3D renderer. The main runtime always uses renderer3d; this adapter remains covered by
// unit tests and is not an automatic WebGL fallback.

import type { EnemyPartDef } from '../../engine/core/assembly.js';
import { actorHpBarColor, actorHpBarRatio } from '../actor-label.js';
import { isActorHpBarViewActor, isTargetViewActor, isViewNoFlashing } from '../view-state.js';
import type { ViewActor, ViewState, ViewZone } from '../view-state.js';

const COLORS: Record<string, string> = {
  danger: '#ef4444',
  safe: '#22c55e',
  'status-slow': '#38bdf8',
  'status-burn': '#f97316',
  ideas: '#64748b',
  link: '#93c5fd',
  portal: '#a78bfa',
  pit: '#020617',
};

export interface Renderer2D {
  resize(): void;
  render(view: ViewState): void;
  dispose(): void;
}

export function createRenderer2D(canvas: HTMLCanvasElement): Renderer2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D context unavailable');

  let cssW = 1;
  let cssH = 1;
  let dpr = 1;
  let scale = 1;
  let offX = 0;
  let offY = 0;
  let arenaW = 18;
  let arenaH = 12;
  let focus = { x: 0, y: 0 };
  let isBig = false;
  let rectFit: { x: number; y: number; w: number; h: number } | null = null;

  const FIT_LIMIT_W = 24;
  const FIT_LIMIT_H = 16;
  // Leave room for edge labels (especially portal names) in the fitted view.
  const FIT_PADDING = 4;

  function resizeTo(w: number, h: number): void {
    arenaW = w;
    arenaH = h;
    isBig = w > FIT_LIMIT_W || h > FIT_LIMIT_H;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssW = window.innerWidth;
    cssH = window.innerHeight;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    if (rectFit) {
      // fit a specific rectangle (boss court during a fight)
      scale = Math.min(cssW / (rectFit.w + FIT_PADDING * 2), cssH / (rectFit.h + FIT_PADDING * 2));
      offX = cssW / 2 - rectFit.x * scale;
      offY = cssH / 2 - rectFit.y * scale;
    } else if (isBig) {
      // fixed readable zoom; camera offset follows the focus
      scale = Math.min(cssW / 34, cssH / 30) * 1.0;
      offX = cssW / 2 - focus.x * scale;
      offY = cssH / 2 - focus.y * scale;
    } else {
      scale = Math.min(cssW / (arenaW + 1), cssH / (arenaH + 1));
      offX = cssW / 2;
      offY = cssH / 2;
    }
  }

  let lastArena = { w: 18, h: 12 };
  function resize(): void {
    resizeTo(lastArena.w, lastArena.h);
  }

  const wx = (x: number) => offX + x * scale;
  const wy = (y: number) => offY + y * scale;

  function drawFloorGrid(): void {
    const spacing = 4;
    const minX = -arenaW / 2;
    const maxX = arenaW / 2;
    const minY = -arenaH / 2;
    const maxY = arenaH / 2;
    ctx!.save();
    ctx!.strokeStyle = 'rgba(71, 85, 105, 0.32)';
    ctx!.lineWidth = 1;
    ctx!.beginPath();
    for (let x = Math.ceil(minX / spacing) * spacing; x <= maxX; x += spacing) {
      ctx!.moveTo(wx(x), wy(minY));
      ctx!.lineTo(wx(x), wy(maxY));
    }
    for (let y = Math.ceil(minY / spacing) * spacing; y <= maxY; y += spacing) {
      ctx!.moveTo(wx(minX), wy(y));
      ctx!.lineTo(wx(maxX), wy(y));
    }
    ctx!.stroke();
    ctx!.restore();
  }

  function drawChunkTerrain(cells: NonNullable<ViewState['terrain']>): void {
    for (const cell of cells) {
      const w = (cell.maxX - cell.minX) * scale;
      const h = (cell.maxY - cell.minY) * scale;
      const x = wx(cell.minX);
      const elevationOffset = cell.elevation * scale * 0.24;
      const y = wy(cell.minY) - elevationOffset;
      ctx!.save();
      if (cell.kind === 'floor') {
        const light = Math.max(0, Math.min(1, 0.5 + cell.elevation * 0.08));
        ctx!.fillStyle = `rgb(${Math.round(32 + light * 18)}, ${Math.round(43 + light * 22)}, ${Math.round(62 + light * 28)})`;
        ctx!.fillRect(x, y, w, h);
        ctx!.strokeStyle = 'rgba(100,116,139,0.28)';
        ctx!.lineWidth = 1;
        ctx!.strokeRect(x, y, w, h);
      } else {
        const bottomOffset = (cell.elevation - cell.pitDepth) * scale * 0.24;
        ctx!.fillStyle = '#334155';
        ctx!.fillRect(x, y, w, h);
        const inset = Math.max(2, Math.min(w, h) * 0.12);
        ctx!.fillStyle = '#111827';
        ctx!.fillRect(x + inset, wy(cell.minY) - bottomOffset + inset, w - inset * 2, h - inset * 2);
        if (cell.liquid) {
          ctx!.fillStyle = cell.liquid.kind === 'water' ? '#0ea5e9' : '#f97316';
          ctx!.globalAlpha = 0.78;
          ctx!.fillRect(x + inset * 2, wy(cell.minY) - cell.liquid.surfaceElevation * scale * 0.24 + inset * 2,
            w - inset * 4, h - inset * 4);
        }
      }
      ctx!.restore();
    }
  }

  function renderZone(z: ViewZone, t: number): void {
    const col = COLORS[z.color] ?? COLORS.ideas;
    const ox = wx(z.offset?.x ?? 0);
    const oy = wy(z.offset?.y ?? 0) - (z.elevation ?? 0) * scale * 0.24;
    const rot = ((z.shape.rotationDeg ?? 0) * Math.PI) / 180;
    ctx!.save();
    ctx!.translate(ox, oy);
    if (rot !== 0) ctx!.rotate(rot);
    const growth = z.scale ?? 1;
    if (growth !== 1) ctx!.scale(growth, growth);
    ctx!.fillStyle = col;
    ctx!.strokeStyle = col;
    ctx!.lineWidth = 2.5;
    let labelY = 0;
    const sh = z.shape;
    const drawOutline = z.outline !== false;
    if (z.color === 'pit' && (sh.shape === 'circle' || sh.shape === 'aabb')) {
      // The alternate adapter uses a blue liquid inset and a slate rim rather than
      // a black square. This is presentation only: no obstacle or damage zone is
      // created here; MapRuntime remains authoritative for liquid behavior.
      const inset = Math.max(0.58, 1 - (z.depth ?? 0.65) * 0.18);
      const liquidColor = z.liquid?.kind === 'water' ? '#0ea5e9' : z.liquid ? '#f97316' : '#111827';
      const paint = (factor: number, fill: string, stroke: string, alpha: number, width: number): void => {
        ctx!.globalAlpha = alpha;
        ctx!.fillStyle = fill;
        ctx!.strokeStyle = stroke;
        ctx!.lineWidth = width;
        if (sh.shape === 'circle') {
          const r = (z.radius > 0 ? z.radius : sh.radius) * scale * factor;
          ctx!.beginPath();
          ctx!.arc(0, 0, r, 0, Math.PI * 2);
          ctx!.fill();
          if (drawOutline) ctx!.stroke();
        } else {
          const w = sh.w * scale * factor;
          const h = sh.h * scale * factor;
          ctx!.fillRect(-w / 2, -h / 2, w, h);
          if (drawOutline) ctx!.strokeRect(-w / 2, -h / 2, w, h);
        }
      };
      paint(1, '#334155', '#64748b', z.opacity, 3);
      paint(inset, liquidColor, z.liquid ? '#67e8f9' : '#475569', 1, 1.5);
      if (z.liquid) paint(inset * 0.72, '#38bdf8', 'transparent', 0.22, 1);
      ctx!.globalAlpha = 1;
      ctx!.restore();
      return;
    }
    if (sh.shape === 'circle') {
      const r = (z.radius > 0 ? z.radius : sh.radius) * scale;
      ctx!.globalAlpha = z.opacity;
      ctx!.beginPath();
      ctx!.arc(0, 0, r, 0, Math.PI * 2);
      ctx!.fill();
      if (drawOutline) {
        ctx!.globalAlpha = 0.95;
        ctx!.stroke();
      }
      labelY = -r;
    } else if (sh.shape === 'aabb') {
      const w = sh.w * scale;
      const h = sh.h * scale;
      ctx!.globalAlpha = z.opacity;
      ctx!.fillRect(-w / 2, -h / 2, w, h);
      if (drawOutline) {
        ctx!.globalAlpha = 0.8;
        ctx!.strokeRect(-w / 2, -h / 2, w, h);
      }
      labelY = -h / 2;
    } else if (sh.shape === 'cone') {
      const r = (z.radius > 0 ? z.radius : sh.radius) * scale;
      const half = (sh.angleDeg * Math.PI) / 360;
      ctx!.globalAlpha = z.opacity;
      ctx!.beginPath();
      ctx!.moveTo(0, 0);
      ctx!.arc(0, 0, r, -half, half);
      ctx!.closePath();
      ctx!.fill();
      if (drawOutline) {
        ctx!.globalAlpha = 0.95;
        ctx!.stroke();
      }
      labelY = -r;
    } else if (sh.shape === 'ring') {
      const inner = sh.innerRadius * scale;
      const outer = sh.outerRadius * scale;
      ctx!.globalAlpha = z.opacity;
      ctx!.beginPath();
      ctx!.arc(0, 0, outer, 0, Math.PI * 2);
      ctx!.arc(0, 0, inner, 0, Math.PI * 2, true);
      ctx!.fill('evenodd');
      if (drawOutline) {
        ctx!.globalAlpha = 0.95;
        ctx!.beginPath();
        ctx!.arc(0, 0, outer, 0, Math.PI * 2);
        ctx!.stroke();
        ctx!.beginPath();
        ctx!.arc(0, 0, inner, 0, Math.PI * 2);
        ctx!.stroke();
      }
      labelY = -outer;
    } else if (sh.shape === 'bar') {
      const hl = (sh.length / 2) * scale;
      const hw = (sh.width / 2) * scale;
      ctx!.globalAlpha = z.opacity;
      ctx!.fillRect(-hl, -hw, hl * 2, hw * 2);
      if (drawOutline) {
        ctx!.globalAlpha = 0.95;
        ctx!.strokeRect(-hl, -hw, hl * 2, hw * 2);
      }
      labelY = -hw;
    } else if (sh.shape === 'cross') {
      const hl = (sh.length / 2) * scale;
      const hw = (sh.width / 2) * scale;
      ctx!.globalAlpha = z.opacity;
      ctx!.fillRect(-hl, -hw, hl * 2, hw * 2);
      ctx!.fillRect(-hw, -hl, hw * 2, hl * 2);
      if (drawOutline) {
        ctx!.globalAlpha = 0.95;
        ctx!.beginPath();
        const P: Array<[number, number]> = [
          [hw, -hl], [hw, -hw], [hl, -hw], [hl, hw], [hw, hw], [hw, hl],
          [-hw, hl], [-hw, hw], [-hl, hw], [-hl, -hw], [-hw, -hw], [-hw, -hl],
        ];
        ctx!.moveTo(P[0][0], P[0][1]);
        for (let i = 1; i < P.length; i++) ctx!.lineTo(P[i][0], P[i][1]);
        ctx!.closePath();
        ctx!.stroke();
      }
      labelY = -hl;
    } else if (sh.shape === 'line') {
      const L = sh.length * scale;
      const w = sh.width * scale;
      const hw = w / 2;
      ctx!.globalAlpha = z.opacity;
      ctx!.beginPath();
      // capsule: rect + rounded ends
      ctx!.moveTo(0, -hw);
      ctx!.lineTo(L, -hw);
      ctx!.arc(L, 0, hw, -Math.PI / 2, Math.PI / 2);
      ctx!.lineTo(0, hw);
      ctx!.arc(0, 0, hw, Math.PI / 2, (Math.PI * 3) / 2);
      ctx!.closePath();
      ctx!.fill();
      if (drawOutline) {
        ctx!.globalAlpha = 0.95;
        ctx!.stroke();
      }
      labelY = -hw - 2;
    }
    ctx!.globalAlpha = 1;
    if (z.label) {
      ctx!.fillStyle = col;
      const labelFontSize = Math.max(8, Math.min(11, scale * 0.8));
      ctx!.font = `${labelFontSize}px system-ui, sans-serif`;
      ctx!.textAlign = 'center';
      ctx!.fillText(z.label, 0, labelY);

    }
    ctx!.restore();
    void t;
  }

  function drawAssemblyPart(actor: ViewActor, part: EnemyPartDef, planarScale: number): void {
    const color = actor.alive ? part.color : 0x475569;
    const width = part.size.x * scale * planarScale;
    const depth = part.size.y * scale * planarScale;
    ctx!.save();
    ctx!.translate(wx(actor.x + part.offset.x * planarScale), wy(actor.y + part.offset.y * planarScale));
    ctx!.rotate(((part.rotationYDeg ?? 0) * Math.PI) / 180);
    ctx!.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
    ctx!.globalAlpha = actor.alive ? 1 : 0.3;
    ctx!.beginPath();
    if (part.shape === 'box') {
      ctx!.rect(-width / 2, -depth / 2, width, depth);
    } else if (part.shape === 'cone') {
      // A triangular top-down silhouette keeps the cone readable in the fallback.
      ctx!.moveTo(0, -depth / 2);
      ctx!.lineTo(width / 2, depth / 2);
      ctx!.lineTo(-width / 2, depth / 2);
      ctx!.closePath();
    } else {
      // Sphere and cylinder have the same elliptical ground-plane footprint.
      ctx!.ellipse(0, 0, width / 2, depth / 2, 0, 0, Math.PI * 2);
    }
    ctx!.fill();
    if (actor.alive) {
      ctx!.strokeStyle = 'rgba(255,255,255,0.65)';
      ctx!.lineWidth = 1.5;
      ctx!.stroke();
    }
    ctx!.restore();
  }

  function drawTargetRings(view: ViewState): void {
    const noFlashing = isViewNoFlashing(view);
    ctx!.save();
    ctx!.lineWidth = Math.max(1, Math.min(1.8, scale * 0.06));
    for (const actor of view.actors) {
      const feedback = actor.alive ? actor.heroFeedback : undefined;
      if (!isTargetViewActor(actor) && !feedback) continue;
      const baseRadius = Math.max(3, (actor.half * 1.8 + 0.25) * scale);
      const radius = feedback && !noFlashing ? baseRadius * (1 + feedback.progress * 0.45) : baseRadius;
      if (feedback) {
        ctx!.strokeStyle = `#${feedback.color.toString(16).padStart(6, '0')}`;
        ctx!.globalAlpha = noFlashing ? 0.55 : 1 - feedback.progress;
      } else {
        ctx!.strokeStyle = actor.kind === 'boss'
          ? 'rgba(240, 171, 252, 0.85)'
          : actor.kind === 'elite'
            ? 'rgba(251, 191, 36, 0.85)'
            : 'rgba(226, 232, 240, 0.72)';
        ctx!.globalAlpha = 1;
      }
      ctx!.beginPath();
      ctx!.arc(wx(actor.x), wy(actor.y), radius, 0, Math.PI * 2);
      ctx!.stroke();
    }
    ctx!.restore();
  }

  function drawProjectiles(view: ViewState): void {
    for (const projectile of view.projectiles ?? []) {
      const x = wx(projectile.x);
      const y = wy(projectile.y);
      const radius = Math.max(2, projectile.radius * scale * 1.5);
      const color = `#${projectile.color.toString(16).padStart(6, '0')}`;
      ctx!.save();
      ctx!.strokeStyle = color;
      ctx!.fillStyle = color;
      ctx!.lineWidth = Math.max(1.5, radius * 0.55);
      ctx!.globalAlpha = 0.55;
      ctx!.beginPath();
      ctx!.moveTo(x - projectile.dir.x * radius * 4, y - projectile.dir.y * radius * 4);
      ctx!.lineTo(x, y);
      ctx!.stroke();
      ctx!.globalAlpha = 1;
      ctx!.beginPath();
      ctx!.arc(x, y, radius, 0, Math.PI * 2);
      ctx!.fill();
      ctx!.restore();
    }
  }

  function drawActorHpBars(view: ViewState): void {
    for (const actor of view.actors) {
      if (!isActorHpBarViewActor(actor)) continue;
      const ratio = actorHpBarRatio(actor);
      if (ratio === undefined) continue;
      const centerX = wx(actor.x);
      const modelRadius = Math.max(3, (actor.half * 1.8 + 0.25) * scale);
      const elevation = (actor.z ?? 0) * scale * 0.24;
      const y = wy(actor.y) - modelRadius - elevation - 8;
      const width = Math.max(18, Math.min(64, actor.half * 3.2 * scale));
      const height = Math.max(2, Math.min(4, scale * 0.12));
      const left = centerX - width / 2;
      ctx!.save();
      ctx!.fillStyle = 'rgba(2, 6, 23, 0.78)';
      ctx!.fillRect(left, y, width, height);
      ctx!.fillStyle = `#${actorHpBarColor(ratio).toString(16).padStart(6, '0')}`;
      ctx!.fillRect(left, y, width * ratio, height);
      ctx!.restore();
    }
  }

  function render(view: ViewState): void {
    const noFlashing = isViewNoFlashing(view);
    const fr = view.focusRect ?? null;
    const rectChanged =
      (fr?.x ?? null) !== (rectFit?.x ?? null) ||
      (fr?.y ?? null) !== (rectFit?.y ?? null) ||
      (fr?.w ?? null) !== (rectFit?.w ?? null) ||
      (fr?.h ?? null) !== (rectFit?.h ?? null);
    const focusChanged = isBig && !fr && (focus.x !== view.focus.x || focus.y !== view.focus.y);
    if (view.arena.w !== lastArena.w || view.arena.h !== lastArena.h || focusChanged || rectChanged) {
      lastArena = { ...view.arena };
      focus = { ...view.focus };
      rectFit = fr ? { ...fr } : null;
      resizeTo(view.arena.w, view.arena.h);
      if (isBig && !rectFit) {
        // after focus change recompute offset
        offX = cssW / 2 - focus.x * scale;
        offY = cssH / 2 - focus.y * scale;
      }
    }
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx!.fillStyle = '#0b0f1a';
    ctx!.fillRect(0, 0, cssW, cssH);

    // Arena floor / real chunk terrain
    const chunkTerrain = view.terrain !== undefined;
    if (chunkTerrain) {
      drawChunkTerrain(view.terrain!);
    } else {
      ctx!.fillStyle = '#161b2c';
      ctx!.fillRect(wx(-arenaW / 2), wy(-arenaH / 2), arenaW * scale, arenaH * scale);
      drawFloorGrid();
      ctx!.strokeStyle = '#334155';
      ctx!.lineWidth = 2;
      ctx!.strokeRect(wx(-arenaW / 2), wy(-arenaH / 2), arenaW * scale, arenaH * scale);
    }

    // Walls (blocking geometry): dark solid blocks
    for (const w of view.walls) {
      ctx!.fillStyle = '#3b4661';
      ctx!.fillRect(wx(w.minX), wy(w.minY), (w.maxX - w.minX) * scale, (w.maxY - w.minY) * scale);
      ctx!.strokeStyle = '#55607d';
      ctx!.lineWidth = 1;
      ctx!.strokeRect(wx(w.minX), wy(w.minY), (w.maxX - w.minX) * scale, (w.maxY - w.minY) * scale);
    }

    // Zones: static fields → danger → safe (safe always drawn last: both colours read)
    const zones = view.zones.filter((zone) => !chunkTerrain || zone.color !== 'pit');
    for (const z of zones) if (z.color !== 'danger' && z.color !== 'safe') renderZone(z, view.timeMs);
    for (const z of zones) if (z.color === 'danger') renderZone(z, view.timeMs);
    for (const z of zones) if (z.color === 'safe') renderZone(z, view.timeMs);
    drawTargetRings(view);

    // Explicit map labels (scene names, location signs and arena instructions).
    for (const label of view.labels ?? []) {
      const x = wx(label.x);
      const y = wy(label.y);
      const fontSize = Math.max(8, Math.min(24, (label.size ?? 1) * scale));
      ctx!.save();
      ctx!.font = `700 ${fontSize}px system-ui, sans-serif`;
      ctx!.textAlign = 'center';
      ctx!.textBaseline = 'middle';
      ctx!.lineWidth = 3;
      ctx!.strokeStyle = 'rgba(2, 6, 23, 0.92)';
      ctx!.strokeText(label.text, x, y);
      ctx!.fillStyle = label.color ?? '#e2e8f0';
      ctx!.fillText(label.text, x, y);
      ctx!.restore();
    }

    // Actors — legacy colored squares, or data-only primitive assemblies. The
    // fallback uses a top-down orthographic projection: X/Y is the footprint,
    // rotationYDeg rotates in that plane, and Z controls painter order.
    for (const a of view.actors) {
      // Dead enemies stay in simulation state, but must not become persistent gray
      // miniatures on the map. The dead player remains visible behind the death overlay.
      if (!a.alive && a.kind !== 'player') continue;
      const pulse = a.alive && !noFlashing ? Math.max(0, Math.min(1, a.pulse ?? 0)) : 0;
      const planarScale = a.alive ? 1 + pulse * 0.18 : 0.5;
      if (a.parts && a.parts.length > 0) {
        const parts = [...a.parts].sort((left, right) => left.offset.z - right.offset.z);
        for (const part of parts) drawAssemblyPart(a, part, planarScale);
        continue;
      }
      const col = `#${a.alive ? a.color.toString(16).padStart(6, '0') : '475569'}`;
      const s = a.half * 2 * scale * planarScale;
      ctx!.fillStyle = col;
      ctx!.globalAlpha = a.alive ? 1 : 0.3;
      ctx!.fillRect(wx(a.x) - s / 2, wy(a.y) - s / 2, s, s);
      if (a.alive) {
        ctx!.strokeStyle = 'rgba(255,255,255,0.65)';
        ctx!.lineWidth = 2;
        ctx!.strokeRect(wx(a.x) - s / 2, wy(a.y) - s / 2, s, s);
      }
      ctx!.globalAlpha = 1;
    }
    drawProjectiles(view);
    drawActorHpBars(view);
  }

  return { resize, render, dispose(): void {} };
}
