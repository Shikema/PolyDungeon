// game/debug-menu.ts
// In-game DEBUG MENU (dev tooling, DOM overlay). Controls the game from outside:
// pause, simulation speed, teleports, test damage/status application, fight reset.
// It only calls public session APIs — no combat formulas live here.

import type { ViewState } from './view-state.js';
import { statusApplyEvent, damageEvent } from '../engine/core/events.js';

export interface TeleportTarget {
  label: string;
  x: number;
  y: number;
  /** Optional scene id for multi-scene maps. */
  sceneId?: string;
}

export interface DebugSummonTarget {
  label: string;
  defId: string;
}

export interface DebugMenuOptions {
  restart: () => void;
  isPaused: () => boolean;
  setPaused: (p: boolean) => void;
  getSpeed: () => number;
  setSpeed: (s: number) => void;
  /** Teleport the player to a world point, optionally changing scene first. */
  teleportTo: (x: number, y: number, sceneId?: string) => void;
  /** Named teleport targets (map-specific, provided by the entry point). */
  getTeleports: () => TeleportTarget[];
  /** Apply test actions through the combat pipeline (status/damage). */
  applyTestStatus: (statusId: string, source?: 'player' | 'enemy' | 'debug') => void;
  applyTestDamage: (amount: number, damageType?: 'physical' | 'pure') => void;
  /** Existing enemy/summon definitions available in the manual test range. */
  getSummons?: () => DebugSummonTarget[];
  summon?: (defId: string) => void;
  killPlayer: () => void;
  killTargets: () => void;
  /** Current view (for live coordinates in the menu). */
  getView: () => ViewState;
  /** Optional persistence actions supplied by the browser entry point. */
  save?: () => void;
  load?: () => void;
  getSaveStatus?: () => string;
}

export interface DebugMenu {
  toggle(): void;
  isOpen(): boolean;
  /** Call each frame to refresh dynamic readouts (coordinates, state). */
  refresh(): void;
  setOpen(v: boolean): void;
}

const STATUSES = ['chilled', 'burning', 'frozen'];

export function createDebugMenu(opts: DebugMenuOptions): DebugMenu {
  const root = document.createElement('div');
  root.id = 'debug-menu';
  root.style.cssText = [
    'position:fixed', 'right:8px', 'top:8px', 'z-index:60', 'width:260px', 'max-height:88vh', 'overflow:auto',
    'background:rgba(2,6,23,0.93)', 'border:1px solid #334155', 'border-radius:10px', 'padding:10px',
    'font:12px/1.45 system-ui,sans-serif', 'color:#e2e8f0', 'display:none',
  ].join(';');
  document.body.appendChild(root);

  const toggleBtn = document.createElement('button');
  toggleBtn.textContent = '⚙ DEBUG';
  toggleBtn.style.cssText = [
    'position:fixed', 'right:8px', 'top:8px', 'z-index:59',
    'background:rgba(2,6,23,0.85)', 'color:#93c5fd', 'border:1px solid #334155', 'border-radius:8px',
    'padding:8px 12px', 'font:700 13px system-ui', 'cursor:pointer',
  ].join(';');
  document.body.appendChild(toggleBtn);

  const live = document.createElement('div');
  live.style.cssText = 'color:#94a3b8;margin-bottom:8px;white-space:pre-line';

  function section(title: string): HTMLDivElement {
    const d = document.createElement('div');
    const h = document.createElement('div');
    h.textContent = title;
    h.style.cssText = 'font-weight:800;color:#fbbf24;margin:8px 0 4px;font-size:11px;letter-spacing:.06em;text-transform:uppercase';
    d.appendChild(h);
    root.appendChild(d);
    return d;
  }

  function btn(parent: HTMLElement, label: string, onClick: () => void, active?: () => boolean): HTMLButtonElement {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText =
      'background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:6px;padding:5px 8px;margin:2px;font:12px system-ui;cursor:pointer';
    b.onclick = (e) => {
      e.stopPropagation();
      onClick();
      refresh();
    };
    if (active) {
      const paint = () => {
        b.style.background = active() ? '#2563eb' : '#1e293b';
      };
      b.addEventListener('click', paint);
      (b as HTMLButtonElement & { __paint?: () => void }).__paint = paint;
    }
    parent.appendChild(b);
    return b;
  }

  root.appendChild(live);

  // ---- Map ----
  const mapSec = section('Map');
  btn(mapSec, 'Restart field', () => opts.restart());

  // ---- Persistence ----
  if (opts.save || opts.load) {
    const saveSec = section('Save / load');
    if (opts.save) btn(saveSec, 'Save session', () => opts.save!());
    if (opts.load) btn(saveSec, 'Load session', () => opts.load!());
  }

  // ---- Simulation ----
  const simSec = section('Simulation');
  btn(simSec, 'Pause / resume', () => opts.setPaused(!opts.isPaused()), () => opts.isPaused());
  for (const s of [1, 2, 4, 8]) {
    btn(simSec, `Speed ${s}×`, () => opts.setSpeed(s), () => opts.getSpeed() === s);
  }

  // ---- Teleport ----
  const tpSec = section('Teleport (player)');
  for (const t of opts.getTeleports()) {
    btn(tpSec, t.label, () => opts.teleportTo(t.x, t.y, t.sceneId));
  }

  // ---- Tests ----
  const testSec = section('Test actions');
  for (const st of STATUSES) {
    btn(testSec, `Apply ${st}`, () => opts.applyTestStatus(st));
  }
  btn(testSec, 'Apply cursed to target', () => opts.applyTestStatus('cursed', 'player'));
  btn(testSec, 'Apply blessed to self', () => opts.applyTestStatus('blessed', 'player'));
  btn(testSec, 'Enemy curses player', () => opts.applyTestStatus('cursed', 'enemy'));
  btn(testSec, 'Damage self 25', () => opts.applyTestDamage(25));
  btn(testSec, 'Damage self pure 25', () => opts.applyTestDamage(25, 'pure'));
  if (opts.getSummons && opts.summon) {
    const summonSec = section('Debug summons');
    for (const target of opts.getSummons()) {
      btn(summonSec, target.label, () => opts.summon!(target.defId));
    }
  }
  btn(testSec, 'Kill self', () => opts.killPlayer());
  btn(testSec, 'Kill targets', () => opts.killTargets());

  function refresh(): void {
    if (root.style.display === 'none') return;
    const v = opts.getView();
    const player = v.actors.find((a) => a.kind === 'player');
    const pos = player ? `${player.x.toFixed(1)}, ${player.y.toFixed(1)}` : '—';
    live.textContent =
      `paused: ${opts.isPaused() ? 'yes' : 'no'}   speed: ${opts.getSpeed()}×\n` +
      `player: ${pos}   t: ${(v.timeMs / 1000).toFixed(1)}s` +
      (opts.getSaveStatus ? `\nsave: ${opts.getSaveStatus()}` : '');
    // repaint active states
    root.querySelectorAll('button').forEach((b) => {
      (b as HTMLButtonElement & { __paint?: () => void }).__paint?.();
    });
  }

  let open = false;
  function setOpen(v: boolean): void {
    open = v;
    root.style.display = v ? 'block' : 'none';
    toggleBtn.style.display = v ? 'none' : 'block';
    if (v) refresh();
  }

  toggleBtn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    setOpen(true);
  });

  // close button at the top of the menu
  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✕ close';
  closeBtn.style.cssText =
    'float:right;background:#334155;color:#fff;border:none;border-radius:6px;padding:3px 8px;font:12px system-ui;cursor:pointer';
  closeBtn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    setOpen(false);
  });
  root.prepend(closeBtn);

  // stop pointer events inside the menu from reaching the touch stick handler
  root.addEventListener('pointerdown', (e) => e.stopPropagation());

  return {
    toggle: () => setOpen(!open),
    isOpen: () => open,
    refresh,
    setOpen,
  };
}
