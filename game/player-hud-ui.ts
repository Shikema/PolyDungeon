// DOM adapter for the canonical player HUD view model. Gameplay state is never
// read here directly; every value comes from ViewState.playerPanel/minimap.

import type { ViewState } from './view-state.js';
import type { MinimapView, PlayerCooldownView, PlayerStatusView } from './player-hud.js';

export interface PlayerHudUI {
  update(view: ViewState): void;
}

function text(document: Document, id: string, value: string): void {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function formatSeconds(milliseconds: number): string {
  return `${(Math.max(0, milliseconds) / 1000).toFixed(1)}s`;
}

function statusIcon(document: Document, status: PlayerStatusView): HTMLElement {
  const icon = document.createElement('span');
  icon.className = 'status-icon';
  icon.dataset.statusId = status.id;
  icon.title = `${status.label} · ×${status.stacks} · ${formatSeconds(status.remainingMs)}`;
  const label = document.createElement('b');
  label.textContent = status.label;
  const meta = document.createElement('small');
  meta.textContent = `×${status.stacks} · ${formatSeconds(status.remainingMs)}`;
  icon.append(label, meta);
  return icon;
}

function cooldownItem(document: Document, cooldown: PlayerCooldownView): HTMLElement {
  const item = document.createElement('div');
  item.className = 'cooldown-item';
  item.dataset.abilityId = cooldown.id;
  item.title = cooldown.label;
  const ring = document.createElement('div');
  ring.className = 'cooldown-ring';
  const label = document.createElement('span');
  label.textContent = cooldown.label;
  ring.appendChild(label);
  const meta = document.createElement('small');
  item.append(ring, meta);
  return item;
}

function drawMinimap(canvas: HTMLCanvasElement, map: MinimapView): void {
  const context = canvas.getContext('2d');
  if (!context) return;
  const width = canvas.width;
  const height = canvas.height;
  const bounds = map.bounds;
  const worldWidth = Math.max(1, bounds.maxX - bounds.minX);
  const worldHeight = Math.max(1, bounds.maxY - bounds.minY);
  const padding = 10;
  const scale = Math.min((width - padding * 2) / worldWidth, (height - padding * 2) / worldHeight);
  const offsetX = (width - worldWidth * scale) / 2;
  const offsetY = (height - worldHeight * scale) / 2;
  const point = (x: number, y: number): { x: number; y: number } => ({
    x: offsetX + (x - bounds.minX) * scale,
    y: offsetY + (bounds.maxY - y) * scale,
  });

  context.clearRect(0, 0, width, height);
  context.fillStyle = '#0f172a';
  context.fillRect(0, 0, width, height);
  context.strokeStyle = '#334155';
  context.lineWidth = 1;
  context.strokeRect(0.5, 0.5, width - 1, height - 1);

  for (const door of map.doors) {
    const p = point(door.x, door.y);
    context.fillStyle = door.locked ? '#ef4444' : '#22c55e';
    context.fillRect(p.x - 3, p.y - 3, 6, 6);
  }
  for (const enemy of map.enemies) {
    const p = point(enemy.x, enemy.y);
    context.fillStyle = enemy.kind === 'boss' ? '#a855f7' : enemy.kind === 'elite' ? '#f59e0b' : '#ef4444';
    context.beginPath();
    context.arc(p.x, p.y, enemy.kind === 'enemy' ? 2.5 : 4, 0, Math.PI * 2);
    context.fill();
  }
  if (map.target) {
    const p = point(map.target.x, map.target.y);
    context.strokeStyle = '#fbbf24';
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(p.x, p.y, 6, 0, Math.PI * 2);
    context.stroke();
  }

  const player = point(map.player.x, map.player.y);
  const facingLength = Math.hypot(map.player.facing.x, map.player.facing.y);
  const fx = facingLength > 1e-9 ? map.player.facing.x / facingLength : 1;
  const fy = facingLength > 1e-9 ? -map.player.facing.y / facingLength : 0;
  context.strokeStyle = '#93c5fd';
  context.fillStyle = '#3b82f6';
  context.lineWidth = 2;
  context.beginPath();
  context.arc(player.x, player.y, 4, 0, Math.PI * 2);
  context.fill();
  context.beginPath();
  context.moveTo(player.x, player.y);
  context.lineTo(player.x + fx * 10, player.y + fy * 10);
  context.stroke();
}

/** Create the browser adapter. The static HTML elements are optional for tests. */
export function createPlayerHudUI(document: Document = globalThis.document): PlayerHudUI {
  const root = document.getElementById('player-hud');
  const canvas = document.getElementById('minimap-canvas') as HTMLCanvasElement | null;
  const statusRoot = document.getElementById('player-status-icons');
  const cooldownRoot = document.getElementById('player-cooldowns');
  const passivesRoot = document.getElementById('player-passives');
  const hpFill = document.getElementById('player-hp-fill');
  let statusSignature = '';
  let cooldownSignature = '';
  let passiveSignature = '';
  const statusParts = new Map<string, { icon: HTMLElement; meta: HTMLElement }>();
  const cooldownParts = new Map<string, { ring: HTMLElement; meta: HTMLElement; item: HTMLElement }>();

  return {
    update(view: ViewState): void {
      const panel = view.playerPanel;
      const map = view.minimap;
      const active = Boolean(panel && map);
      document.body.classList.toggle('player-hud-active', active);
      if (!root) return;
      root.hidden = !active;
      if (!panel || !map) return;
      root.classList.toggle('no-flashing', view.noFlashing === true || view.flashing === 'no-flashing');

      const className = panel.subclassName
        ? [panel.className, panel.subclassName].filter(Boolean).join(' · ')
        : panel.baseKitName ?? panel.className;
      text(document, 'player-class', className);
      text(document, 'player-level', panel.maxLevel > 0
        ? `LV ${panel.level}/${panel.maxLevel} · XP ${panel.xp}`
        : 'LV —');
      text(document, 'player-hp-text', `${Math.ceil(panel.hp)} / ${Math.ceil(panel.maxHp)}`);
      text(document, 'player-stats', `ATK ${panel.stats.attack} · DEF ${panel.stats.defense} · SPD ${panel.stats.speed.toFixed(2)}`);
      text(document, 'player-dps', panel.dps === undefined ? '—' : `${Math.round(panel.dps * 10) / 10}/s`);
      text(document, 'minimap-objective', map.objective);
      if (hpFill) hpFill.style.width = `${panel.hpRatio * 100}%`;

      const nextPassiveSignature = panel.passives.map((passive) => `${passive.id}:${passive.label}:${passive.level}`).join('|');
      if (passivesRoot && nextPassiveSignature !== passiveSignature) {
        passiveSignature = nextPassiveSignature;
        passivesRoot.replaceChildren(...panel.passives.map((passive) => {
          const item = document.createElement('span');
          item.className = 'passive-item';
          item.dataset.passiveId = passive.id;
          const label = document.createElement('b');
          label.textContent = passive.label;
          const level = document.createElement('small');
          level.textContent = `×${passive.level}`;
          item.append(label, level);
          return item;
        }));
      }

      const nextStatusSignature = panel.statuses.map((status) => `${status.id}:${status.stacks}`).join('|');
      if (statusRoot && nextStatusSignature !== statusSignature) {
        statusSignature = nextStatusSignature;
        statusParts.clear();
        const icons = panel.statuses.map((status) => {
          const icon = statusIcon(document, status);
          const meta = icon.querySelector('small');
          if (meta) statusParts.set(status.id, { icon, meta: meta as HTMLElement });
          return icon;
        });
        statusRoot.replaceChildren(...icons);
      }
      for (const status of panel.statuses) {
        const parts = statusParts.get(status.id);
        if (!parts) continue;
        parts.meta.textContent = `×${status.stacks} · ${formatSeconds(status.remainingMs)}`;
        parts.icon.title = `${status.label} · ×${status.stacks} · ${formatSeconds(status.remainingMs)}`;
      }

      const nextCooldownSignature = panel.cooldowns.map((cooldown) => `${cooldown.id}:${cooldown.label}`).join('|');
      if (cooldownRoot && nextCooldownSignature !== cooldownSignature) {
        cooldownSignature = nextCooldownSignature;
        cooldownParts.clear();
        const items = panel.cooldowns.map((cooldown) => {
          const item = cooldownItem(document, cooldown);
          const ring = item.querySelector('.cooldown-ring') as HTMLElement | null;
          const meta = item.querySelector('small') as HTMLElement | null;
          if (ring && meta) cooldownParts.set(cooldown.id, { ring, meta, item });
          return item;
        });
        cooldownRoot.replaceChildren(...items);
      }
      for (const cooldown of panel.cooldowns) {
        const parts = cooldownParts.get(cooldown.id);
        if (!parts) continue;
        parts.ring.style.setProperty('--cooldown-deg', `${cooldown.progress * 360}deg`);
        parts.ring.setAttribute('aria-label', `${cooldown.label}: ${cooldown.remainingMs > 0 ? formatSeconds(cooldown.remainingMs) : 'ready'}`);
        parts.meta.textContent = cooldown.remainingMs > 0 ? formatSeconds(cooldown.remainingMs) : 'READY';
        parts.item.classList.toggle('ready', cooldown.remainingMs <= 0);
      }
      if (canvas) drawMinimap(canvas, map);
    },
  };
}
