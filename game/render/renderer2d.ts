// game/render/renderer2d.ts
// Alternate Canvas2D adapter — top-down flat view driven by the same ViewState as the
// 3D renderer. The main runtime always uses renderer3d; this adapter remains covered by
// unit tests and is not an automatic WebGL fallback.

import type { EnemyPartDef } from '../../engine/core/assembly.js';
import { formatHp } from '../actor-label.js';
import { isStatusPlateViewActor, isTargetViewActor } from '../view-state.js';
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

  function renderZone(z: ViewZone, t: number): void {
    const col = COLORS[z.color] ?? COLORS.ideas;
    const ox = wx(z.offset?.x ?? 0);
    const oy = wy(z.offset?.y ?? 0);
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
      // Two inset floor layers read as a dark depression in the top-down adapter.
      // This is presentation only: no obstacle or damage zone is created here.
      const inset = Math.max(0.58, 1 - (z.depth ?? 0.65) * 0.18);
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
      paint(1, '#020617', '#475569', z.opacity, 3);
      paint(inset, '#000000', '#111827', 1, 1.5);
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
    ctx!.save();
    ctx!.lineWidth = Math.max(1, Math.min(1.8, scale * 0.06));
    for (const actor of view.actors) {
      if (!isTargetViewActor(actor)) continue;
      const radius = Math.max(3, (actor.half * 1.8 + 0.25) * scale);
      ctx!.strokeStyle = actor.kind === 'boss'
        ? 'rgba(240, 171, 252, 0.85)'
        : actor.kind === 'elite'
          ? 'rgba(251, 191, 36, 0.85)'
          : 'rgba(226, 232, 240, 0.72)';
      ctx!.beginPath();
      ctx!.arc(wx(actor.x), wy(actor.y), radius, 0, Math.PI * 2);
      ctx!.stroke();
    }
    ctx!.restore();
  }

  function drawActorStatus(view: ViewState): void {
    const actors = view.actors.filter((actor) =>
      isStatusPlateViewActor(actor)
      && actor.name !== undefined
      && actor.hp !== undefined
      && actor.maxHp !== undefined
      && actor.maxHp > 0,
    );
    if (actors.length === 0) return;

    const fontSize = Math.max(8, Math.min(12, scale * 0.5));
    const plateHeight = 28;
    const gap = 6;
    for (const actor of actors) {
      if (actor.name === undefined || actor.hp === undefined || actor.maxHp === undefined) continue;
      const hpText = formatHp(actor.hp, actor.maxHp);
      const textLength = Math.max(actor.name.length, hpText.length + 3);
      const width = Math.max(54, Math.min(140, textLength * fontSize * 0.62 + 14));
      const centerX = wx(actor.x);
      // Anchor the plate to the actor's own footprint. Never move it sideways or
      // into a fallback grid when labels or actors are crowded.
      const modelRadius = Math.max(3, (actor.half * 1.8 + 0.25) * scale);
      const modelTop = wy(actor.y) - modelRadius;
      const rect = {
        x: centerX - width / 2,
        y: modelTop - gap - plateHeight,
        w: width,
        h: plateHeight,
      };
      ctx!.save();
      ctx!.fillStyle = 'rgba(2, 6, 23, 0.88)';
      ctx!.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx!.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      ctx!.lineWidth = 1;
      ctx!.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
      ctx!.font = `700 ${fontSize}px system-ui, sans-serif`;
      ctx!.textAlign = 'center';
      ctx!.textBaseline = 'middle';
      ctx!.fillStyle = actor.kind === 'boss' ? '#f0abfc' : actor.kind === 'elite' ? '#fbbf24' : '#e2e8f0';
      ctx!.fillText(actor.name, centerX, rect.y + 8, rect.w - 10);
      ctx!.font = `600 ${fontSize}px system-ui, sans-serif`;
      ctx!.fillStyle = '#cbd5e1';
      ctx!.fillText(formatHp(actor.hp, actor.maxHp), centerX, rect.y + 20, rect.w - 10);
      ctx!.restore();
    }
  }

  function render(view: ViewState): void {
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

    // Arena floor
    ctx!.fillStyle = '#161b2c';
    ctx!.fillRect(wx(-arenaW / 2), wy(-arenaH / 2), arenaW * scale, arenaH * scale);
    drawFloorGrid();
    ctx!.strokeStyle = '#334155';
    ctx!.lineWidth = 2;
    ctx!.strokeRect(wx(-arenaW / 2), wy(-arenaH / 2), arenaW * scale, arenaH * scale);

    // Walls (blocking geometry): dark solid blocks
    for (const w of view.walls) {
      ctx!.fillStyle = '#3b4661';
      ctx!.fillRect(wx(w.minX), wy(w.minY), (w.maxX - w.minX) * scale, (w.maxY - w.minY) * scale);
      ctx!.strokeStyle = '#55607d';
      ctx!.lineWidth = 1;
      ctx!.strokeRect(wx(w.minX), wy(w.minY), (w.maxX - w.minX) * scale, (w.maxY - w.minY) * scale);
    }

    // Zones: static fields → danger → safe (safe always drawn last: both colours read)
    for (const z of view.zones) if (z.color !== 'danger' && z.color !== 'safe') renderZone(z, view.timeMs);
    for (const z of view.zones) if (z.color === 'danger') renderZone(z, view.timeMs);
    for (const z of view.zones) if (z.color === 'safe') renderZone(z, view.timeMs);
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
      const pulse = a.alive ? Math.max(0, Math.min(1, a.pulse ?? 0)) : 0;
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
    drawActorStatus(view);
  }

  return { resize, render, dispose(): void {} };
}
