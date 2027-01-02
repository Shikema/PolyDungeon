// game/debug-menu.ts
// In-game DEBUG MENU (dev tooling, DOM overlay). Controls the game from outside:
// pause, simulation speed, teleports, test damage/status application, fight reset.
// It only calls public session APIs — no combat formulas live here.

import type { ViewState } from './view-state.js';
import type { TerrainAction } from './terrain-controls.js';
import type { PerformanceTelemetry } from './performance.js';
import type { RunDoorDirection } from './run-state.js';
import {
  CAMERA_DISTANCE_DEFAULT,
  CAMERA_DISTANCE_MAX,
  CAMERA_DISTANCE_MIN,
  CAMERA_DISTANCE_STEP,
  sanitizeCameraDistance,
} from './render/camera-settings.js';

export interface TeleportTarget {
  label: string;
  x: number;
  y: number;
  /** Optional legacy debug label; replacement maps use arenaId instead. */
  sceneId?: string;
  /** Direct retained-arena target for the replacement session. */
  arenaId?: 'boss' | 'elite';
}

export interface DebugSummonTarget {
  label: string;
  defId: string;
}

export type DebugAttackSlot = 'main' | 'background';

export interface DebugAiPattern {
  id: string;
  label: string;
  parallel: boolean;
}

export interface DebugAiState {
  /** Live actor whose controller is currently exposed by the debug controls. */
  actorId?: string;
  profile?: 'basic' | 'full';
  phase: string;
  forcedMain: string | null;
  forcedBackground: string | null;
  patterns: DebugAiPattern[];
}

export interface DebugMenuOptions {
  restart: () => void;
  /** Isolated debug benchmark; the normal session is retained by the entry point. */
  startStressRoom?: () => void;
  exitStressRoom?: () => void;
  getPerformance?: () => PerformanceTelemetry;
  chooseRunDoor?: (direction: RunDoorDirection) => void;
  isPaused: () => boolean;
  setPaused: (p: boolean) => void;
  getSpeed: () => number;
  setSpeed: (s: number) => void;
  /** Optional user-controlled camera distance, independent of simulation state. */
  getCameraDistance?: () => number;
  setCameraDistance?: (distance: number) => void;
  getQualityProfile?: () => 'normal' | 'low';
  setQualityProfile?: (profile: 'normal' | 'low') => void;
  /** Teleport the player to a world point, optionally changing scene first. */
  teleportTo: (x: number, y: number, sceneId?: string, arenaId?: 'boss' | 'elite') => void;
  /** Named teleport targets (map-specific, provided by the entry point). */
  getTeleports: () => TeleportTarget[];
  /** Apply test actions through the combat pipeline (status/damage). */
  applyTestStatus: (statusId: string, source?: 'player' | 'enemy' | 'debug') => void;
  applyTestDamage: (amount: number, damageType?: 'physical' | 'pure', target?: 'player' | 'enemy') => void;
  clearTestStatuses?: () => void;
  /** Existing enemy/summon definitions available in the manual test range. */
  getSummons?: () => DebugSummonTarget[];
  summon?: (defId: string) => void;
  /** Optional manual-only temporary-wall deformation prototype. */
  deformManual?: () => void;
  clearManualDeformation?: () => void;
  /** Real canonical chunk/cell deformation commands for the current player cell. */
  applyTerrain?: (action: TerrainAction) => void;
  killPlayer: () => void;
  killTargets: () => void;
  /** Current view (for live coordinates and the shared AI/HUD readout). */
  getView: () => ViewState;
  /** Optional boss-controller debug hooks. The section stays available across scenes. */
  getAi?: () => DebugAiState | undefined;
  forcePattern?: (patternId: string, slot: DebugAttackSlot) => void;
  clearForcedPatterns?: () => void;
  /** Optional persistence actions supplied by the browser entry point. */
  save?: () => void;
  load?: () => void;
  getSaveStatus?: () => string;
}

export interface DebugMenu {
  toggle(): void;
  isOpen(): boolean;
  /** Call each frame to refresh dynamic readouts (coordinates, state). */
  refresh(view?: ViewState): void;
  setOpen(v: boolean): void;
}

const STATUSES = ['chilled', 'burning', 'frozen'];
const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

export function createDebugMenu(opts: DebugMenuOptions): DebugMenu {
  let refreshCamera = (): void => {};
  const root = document.createElement('div');
  root.id = 'debug-menu';
  root.style.cssText = [
    'position:fixed', 'right:8px', 'top:8px', 'z-index:60', 'box-sizing:border-box', 'width:min(300px,calc(100vw - 16px))',
    'max-height:calc(100vh - 16px)', 'overflow:auto', 'background:rgba(2,6,23,0.95)',
    'border:1px solid #334155', 'border-radius:10px', 'padding:10px',
    'font:12px/1.4 system-ui,sans-serif', 'color:#e2e8f0', 'display:none',
  ].join(';');
  document.body.appendChild(root);

  const toggleBtn = document.createElement('button');
  toggleBtn.id = 'debug-toggle';
  toggleBtn.textContent = '⚙ DEBUG';
  toggleBtn.style.cssText = [
    'position:fixed', 'right:8px', 'top:8px', 'z-index:59',
    'background:rgba(2,6,23,0.85)', 'color:#93c5fd', 'border:1px solid #334155', 'border-radius:8px',
    'padding:8px 12px', 'font:700 13px system-ui', 'cursor:pointer',
  ].join(';');
  document.body.appendChild(toggleBtn);

  // Keep this as the first div in the menu: browser smoke tests and the debug
  // readout both rely on its compact `t: …s` text.
  const live = document.createElement('div');
  live.style.cssText = 'color:#94a3b8;margin-bottom:8px;white-space:pre-line;overflow-wrap:anywhere';

  /** A collapsible category keeps the phone debug panel scrollable and compact. */
  function section(title: string, open = false): HTMLDivElement {
    const details = document.createElement('details');
    details.dataset.debugSection = title;
    details.open = open;
    details.style.cssText = 'margin:6px 0;border-top:1px solid #243047;padding-top:4px';
    const summary = document.createElement('summary');
    summary.textContent = title;
    summary.style.cssText = 'cursor:pointer;font-weight:800;color:#fbbf24;font-size:11px;letter-spacing:.06em;text-transform:uppercase;padding:3px 0';
    const content = document.createElement('div');
    content.style.cssText = 'padding:2px 0 4px';
    details.append(summary, content);
    root.appendChild(details);
    return content;
  }

  function btn(parent: HTMLElement, label: string, onClick: () => void, active?: () => boolean): HTMLButtonElement {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText =
      'background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:6px;padding:5px 8px;margin:2px;font:12px system-ui;cursor:pointer;min-height:28px';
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

  if (opts.startStressRoom || opts.exitStressRoom) {
    const stressSec = section('Stress benchmark', true);
    if (opts.startStressRoom) btn(stressSec, 'Start 1000-enemy stress room', () => opts.startStressRoom!());
    if (opts.exitStressRoom) btn(stressSec, 'Exit stress room', () => opts.exitStressRoom!());
  }

  if (opts.chooseRunDoor) {
    const runSec = section('Run doors');
    for (const direction of ['north', 'right', 'south', 'left'] as const) {
      btn(runSec, `Choose ${direction} door`, () => opts.chooseRunDoor!(direction));
    }
  }

  if (opts.applyTerrain) {
    const terrainSec = section('Chunk terrain', true);
    btn(terrainSec, 'Raise chunk here', () => opts.applyTerrain!('raise-chunk'));
    btn(terrainSec, 'Lower chunk here', () => opts.applyTerrain!('lower-chunk'));
    btn(terrainSec, 'Raise cell here', () => opts.applyTerrain!('raise-cell'));
    btn(terrainSec, 'Lower cell here', () => opts.applyTerrain!('lower-cell'));
    btn(terrainSec, 'Water pit cell', () => opts.applyTerrain!('water-cell'));
    btn(terrainSec, 'Dry pit cell', () => opts.applyTerrain!('dry-cell'));
    btn(terrainSec, 'Restore cell floor', () => opts.applyTerrain!('restore-cell'));
  }

  // ---- Persistence ----
  if (opts.save || opts.load) {
    const saveSec = section('Save / load');
    if (opts.save) btn(saveSec, 'Save session', () => opts.save!());
    if (opts.load) btn(saveSec, 'Load session', () => opts.load!());
  }

  // ---- Simulation ----
  const simSec = section('Simulation', true);
  btn(simSec, 'Pause / resume', () => opts.setPaused(!opts.isPaused()), () => opts.isPaused());
  for (const speed of SPEEDS) {
    btn(simSec, `Speed ${speed}×`, () => opts.setSpeed(speed), () => opts.getSpeed() === speed);
  }

  // ---- Camera ----
  if (opts.getCameraDistance && opts.setCameraDistance) {
    const cameraSec = section('Camera');
    const label = document.createElement('label');
    label.style.cssText = 'display:flex;align-items:center;gap:6px;margin:4px 2px;color:#cbd5e1';
    label.appendChild(document.createTextNode('Distance'));
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(CAMERA_DISTANCE_MIN);
    input.max = String(CAMERA_DISTANCE_MAX);
    input.step = String(CAMERA_DISTANCE_STEP);
    input.dataset.debugCameraDistance = 'true';
    input.setAttribute('aria-label', 'Camera distance');
    input.style.cssText = 'flex:1;min-width:80px;accent-color:#60a5fa';
    const output = document.createElement('output');
    output.style.cssText = 'min-width:42px;text-align:right;color:#93c5fd;font-variant-numeric:tabular-nums';
    const sync = () => {
      const value = sanitizeCameraDistance(opts.getCameraDistance!());
      input.value = String(value);
      output.textContent = `${value.toFixed(2)}×`;
    };
    refreshCamera = sync;
    input.addEventListener('input', () => {
      opts.setCameraDistance!(Number(input.value));
      sync();
    });
    // Arrow keys adjust the slider without also moving the player.
    input.addEventListener('keydown', (event) => event.stopPropagation());
    input.addEventListener('keyup', (event) => event.stopPropagation());
    label.append(input, output);
    cameraSec.appendChild(label);
    btn(cameraSec, 'Reset camera', () => opts.setCameraDistance!(CAMERA_DISTANCE_DEFAULT));
    sync();
  }

  // ---- Presentation quality (never changes canonical simulation) ----
  if (opts.getQualityProfile && opts.setQualityProfile) {
    const qualitySec = section('Quality');
    btn(qualitySec, 'Normal quality', () => opts.setQualityProfile!('normal'), () => opts.getQualityProfile!() === 'normal');
    btn(qualitySec, 'Low-end preset', () => opts.setQualityProfile!('low'), () => opts.getQualityProfile!() === 'low');
  }

  // ---- Boss AI ----
  // The controls are created up front because the initial scene is the hub. They
  // are refreshed/disabled when another scene has no boss controller.
  let aiSelect: HTMLSelectElement | null = null;
  let aiNote: HTMLDivElement | null = null;
  let forceMainBtn: HTMLButtonElement | null = null;
  let forceBackgroundBtn: HTMLButtonElement | null = null;
  let clearForcedBtn: HTMLButtonElement | null = null;
  let aiOptionsSignature = '';
  if (opts.getAi) {
    const aiSec = section('Boss AI');
    aiNote = document.createElement('div');
    aiNote.style.cssText = 'color:#94a3b8;margin:3px 2px;white-space:pre-line;overflow-wrap:anywhere';
    aiSec.appendChild(aiNote);
    aiSelect = document.createElement('select');
    aiSelect.dataset.debugAiSelect = 'true';
    aiSelect.style.cssText = 'box-sizing:border-box;width:calc(100% - 4px);margin:3px 2px;background:#1e293b;color:#e2e8f0;border:1px solid #475569;border-radius:6px;padding:5px;font:12px system-ui';
    aiSec.appendChild(aiSelect);
    if (opts.forcePattern) {
      forceMainBtn = btn(aiSec, 'Force next main', () => {
        if (aiSelect?.value) opts.forcePattern!(aiSelect.value, 'main');
      });
      forceBackgroundBtn = btn(aiSec, 'Force next background', () => {
        if (aiSelect?.value) opts.forcePattern!(aiSelect.value, 'background');
      });
    }
    if (opts.clearForcedPatterns) {
      clearForcedBtn = btn(aiSec, 'Clear forced patterns', () => opts.clearForcedPatterns!());
    }
  }

  function refreshAi(): void {
    if (!aiSelect || !aiNote) return;
    const state = opts.getAi?.();
    const signature = state ? JSON.stringify(state.patterns) : 'no-boss';
    if (signature !== aiOptionsSignature) {
      aiOptionsSignature = signature;
      const previous = aiSelect.value;
      aiSelect.replaceChildren();
      if (!state || state.patterns.length === 0) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = state ? 'No patterns for this phase' : 'No boss in this scene';
        aiSelect.appendChild(option);
      } else {
        for (const pattern of state.patterns) {
          const option = document.createElement('option');
          option.value = pattern.id;
          option.textContent = `${pattern.label}${pattern.parallel ? ' (background)' : ''}`;
          aiSelect.appendChild(option);
        }
        if (Array.from(aiSelect.options).some((option) => option.value === previous)) aiSelect.value = previous;
      }
    }
    const available = !!state && state.patterns.length > 0;
    if (forceMainBtn) forceMainBtn.disabled = !available;
    if (forceBackgroundBtn) forceBackgroundBtn.disabled = !available;
    if (clearForcedBtn) clearForcedBtn.disabled = !state;
    aiNote.textContent = state
      ? `${state.actorId ? `actor: ${state.actorId} · ${state.profile ?? 'pattern'}\n` : ''}phase: ${state.phase}\nforced main: ${state.forcedMain ?? '—'} · forced background: ${state.forcedBackground ?? '—'}`
      : 'Pattern AI: no active boss/debug controller in this scene.';
  }

  // ---- Teleport ----
  const tpSec = section('Teleport (player)');
  for (const target of opts.getTeleports()) {
    btn(tpSec, target.label, () => {
      // Targets are session-aware; keep the existing buttons valid after a run,
      // map load, or stress-room transition changes the active coordinate space.
      const current = opts.getTeleports().find((candidate) => candidate.label === target.label) ?? target;
      opts.teleportTo(current.x, current.y, current.sceneId, current.arenaId);
    });
  }

  // ---- Tests ----
  const testSec = section('Test actions');
  for (const status of STATUSES) {
    btn(testSec, `Apply ${status}`, () => opts.applyTestStatus(status));
  }
  btn(testSec, 'Apply cursed to target', () => opts.applyTestStatus('cursed', 'player'));
  btn(testSec, 'Apply blessed to self', () => opts.applyTestStatus('blessed', 'player'));
  btn(testSec, 'Enemy curses player', () => opts.applyTestStatus('cursed', 'enemy'));
  if (opts.clearTestStatuses) btn(testSec, 'Clear player statuses', () => opts.clearTestStatuses!());
  btn(testSec, 'Damage self 25', () => opts.applyTestDamage(25));
  btn(testSec, 'Damage self pure 25', () => opts.applyTestDamage(25, 'pure'));
  btn(testSec, 'Damage enemy 25', () => opts.applyTestDamage(25, 'physical', 'enemy'));
  btn(testSec, 'Damage enemy pure 25', () => opts.applyTestDamage(25, 'pure', 'enemy'));

  // ---- Summons are a separate category, not hidden inside Test actions. ----
  if (opts.getSummons && opts.summon) {
    const summonSec = section('Debug summons');
    for (const target of opts.getSummons()) {
      btn(summonSec, target.label, () => opts.summon!(target.defId));
    }
  }
  if (opts.deformManual || opts.clearManualDeformation) {
    const deformationSec = section('Manual map deformation');
    if (opts.deformManual) btn(deformationSec, 'Raise temporary wall (TTL)', () => opts.deformManual!());
    if (opts.clearManualDeformation) btn(deformationSec, 'Clear deformation', () => opts.clearManualDeformation!());
  }
  btn(testSec, 'Kill self', () => opts.killPlayer());
  btn(testSec, 'Kill targets', () => opts.killTargets());

  function refresh(providedView?: ViewState): void {
    if (root.style.display === 'none') return;
    refreshAi();
    const view = providedView ?? opts.getView();
    const player = view.actors.find((actor) => actor.kind === 'player');
    const pos = player ? `${player.x.toFixed(1)}, ${player.y.toFixed(1)}` : '—';
    const ai = view.hud.lines.find(([key]) => key === 'AI')?.[1] ?? '—';
    const scene = view.hud.lines.find(([key]) => key === 'Scene')?.[1];
    const chunks = view.hud.lines.find(([key]) => key === 'Chunks')?.[1];
    const performance = opts.getPerformance?.();
    live.textContent =
      `paused: ${opts.isPaused() ? 'yes' : 'no'}   speed: ${opts.getSpeed()}×\n` +
      `player: ${pos}   t: ${(view.timeMs / 1000).toFixed(1)}s\n` +
      `AI: ${ai}` +
      (scene ? `\nscene: ${scene}` : '') +
      (chunks ? ` · chunks: ${chunks}` : '') +
      (performance ? `\nFPS: ${performance.fps.toFixed(1)} · frame ${performance.frameMs.toFixed(1)} ms · sim ${performance.simulationMs.toFixed(1)} ms · view ${performance.viewMs.toFixed(1)} ms · render ${performance.renderMs.toFixed(1)} ms` : '') +
      (performance ? `\nactors: ${performance.actors} · enemies: ${performance.enemies} · projectiles: ${performance.projectiles} · AI: ${performance.aiControllers}` : '') +
      (opts.getSaveStatus ? `\nsave: ${opts.getSaveStatus()}` : '');
    refreshCamera();
    // Repaint active states.
    root.querySelectorAll('button').forEach((button) => {
      (button as HTMLButtonElement & { __paint?: () => void }).__paint?.();
    });
  }

  let open = false;
  function setOpen(value: boolean): void {
    open = value;
    root.style.display = value ? 'block' : 'none';
    toggleBtn.style.display = value ? 'none' : 'block';
    if (value) refresh();
  }

  toggleBtn.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    setOpen(true);
  });

  // Close button at the top of the menu.
  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✕ close';
  closeBtn.style.cssText =
    'float:right;background:#334155;color:#fff;border:none;border-radius:6px;padding:3px 8px;font:12px system-ui;cursor:pointer';
  closeBtn.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    setOpen(false);
  });
  root.prepend(closeBtn);

  // Stop pointer events inside the menu from reaching the touch stick handler.
  root.addEventListener('pointerdown', (event) => event.stopPropagation());

  return {
    toggle: () => setOpen(!open),
    isOpen: () => open,
    refresh,
    setOpen,
  };
}
