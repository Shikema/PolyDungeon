// game/main.ts
// Browser entry point. ONE main map — the 100×100 field with the test sites and the
// boss court (trigger-gated fight). Plus a DEBUG MENU (⚙) for pause, simulation
// speed, teleports and test actions. All rules live in engine/; the map exposes the
// same ViewState to whichever renderer is active.

import { KeyboardInputAdapter } from '../engine/adapters/input-keyboard.js';
import { createTouchControls } from '../engine/adapters/input-touch.js';
import { createField, stepField, type FieldSession } from './field.js';
import { fieldView } from './field-view.js';
import { createRenderer3D } from './render/renderer3d.js';
import { createRenderer2D } from './render/renderer2d.js';
import { createDebugMenu, type TeleportTarget } from './debug-menu.js';
import { FIXED_STEP_MS } from '../engine/sim/simulation.js';
import type { ViewState } from './view-state.js';
import type { InputCommand } from '../engine/sim/input.js';
import { statusApplyEvent, damageEvent } from '../engine/core/events.js';
import { BOSS_COURT, FIELD_ZONES } from './content/field.js';

// ---------------------------------------------------------------------------
// Visible diagnostics — never fail silently.
// ---------------------------------------------------------------------------

function showNotice(text: string, kind: 'error' | 'info' = 'error'): void {
  let el = document.getElementById('err');
  if (!el) {
    el = document.createElement('div');
    el.id = 'err';
    el.style.cssText =
      'position:fixed;left:8px;right:8px;bottom:64px;z-index:99;padding:10px 12px;border-radius:8px;' +
      'font:12px/1.4 monospace;white-space:pre-wrap;word-break:break-word;';
    document.body.appendChild(el);
  }
  el.style.background = kind === 'error' ? 'rgba(127,29,29,0.92)' : 'rgba(30,58,138,0.92)';
  el.style.border = kind === 'error' ? '1px solid #ef4444' : '1px solid #3b82f6';
  el.style.color = '#fff';
  el.textContent = text;
  el.style.display = 'block';
}

window.addEventListener('error', (e) => showNotice(`Ошибка: ${e.message || String(e.error)}`));
window.addEventListener('unhandledrejection', (e) => showNotice(`Ошибка (promise): ${String((e as PromiseRejectionEvent).reason)}`));

try {
  main();
} catch (err) {
  showNotice(`Ошибка запуска: ${err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)}`);
}

function main(): void {
  const canvas = document.getElementById('game') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('canvas #game not found');

  // --- Session state ---
  let field: FieldSession = createField();
  let paused = false;
  let simSpeed = 1;

  interface RendererLike {
    resize(): void;
    render(v: ViewState): void;
  }
  let renderer: RendererLike;
  try {
    renderer = createRenderer3D(canvas);
  } catch (err) {
    renderer = createRenderer2D(canvas);
    showNotice('WebGL недоступен — работает 2D-режим (Canvas2D).', 'info');
    console.warn('WebGL renderer failed, using Canvas2D:', err);
  }

  const kb = new KeyboardInputAdapter({ actorId: 'player' });
  const touch = createTouchControls({ actorId: 'player' });

  /** Keyboard AND stick both work at once (a touch laptop / phone with a keyboard). */
  function currentCommand(): InputCommand {
    const k = kb.currentCommand();
    if (!touch.enabled) return k;
    const t = touch.currentCommand();
    let x = k.moveX + t.moveX;
    let y = k.moveY + t.moveY;
    const l = Math.hypot(x, y);
    if (l > 1) {
      x /= l;
      y /= l;
    }
    return { actorId: 'player', moveX: x, moveY: y };
  }

  const hint = document.getElementById('hint');
  if (hint) {
    hint.textContent = touch.enabled
      ? 'Drag on the left — move (WASD works too). Attack is automatic. ⚙ debug menu.'
      : 'WASD / arrows — move. Attack is automatic. R — restart. F3/` — debug menu.';
  }

  const hudRoot = document.querySelector('.hud');
  const hudMsg = document.getElementById('msg');
  const overlay = document.getElementById('overlay');
  let lastHud = '';

  function applyView(view: ViewState): void {
    if (hudRoot) {
      const sig = view.hud.title + '|' + view.hud.lines.map((l) => l.join('=')).join('|');
      if (sig !== lastHud) {
        lastHud = sig;
        hudRoot.innerHTML =
          `<div style="font-weight:800;color:#fbbf24">${view.hud.title}</div>` +
          view.hud.lines.map(([k, v]) => `<div>${k}: <b>${v}</b></div>`).join('');
      }
    }
    if (hudMsg) hudMsg.textContent = view.hud.msg;

    if (overlay) {
      if (field.flags.won) overlay.textContent = 'VICTORY — boss defeated. Tap here / R to restart.';
      else if (field.flags.playerDead) overlay.textContent = 'YOU DIED — tap here / R to restart.';
      else overlay.textContent = '';
      overlay.style.display = overlay.textContent ? 'block' : 'none';
    }
  }

  function restart(): void {
    field = createField();
    lastHud = '';
    paused = false;
  }

  function currentView(): ViewState {
    return fieldView(field);
  }

  function stepOnce(cmd: InputCommand): void {
    if (paused) return;
    if (!field.flags.playerDead && !field.flags.won) stepField(field, [cmd]);
  }

  // ---------------------------------------------------------------------------
  // Debug menu
  // ---------------------------------------------------------------------------

  const teleports: TeleportTarget[] = [
    { label: 'Main square', x: 0, y: 8 },
    { label: 'Chill field', x: -30, y: 28 },
    { label: 'Burn field', x: -30, y: -28 },
    { label: 'Dummies', x: 0, y: -27 },
    { label: 'Boss door', x: BOSS_COURT.center.x - BOSS_COURT.w / 2 - 1.5, y: BOSS_COURT.center.y },
    { label: 'Boss court', x: BOSS_COURT.center.x - 8, y: BOSS_COURT.center.y },
    { label: 'Court corner', x: BOSS_COURT.center.x + 9.5, y: BOSS_COURT.center.y + 5 },
    { label: 'Ideas A', x: 28, y: 28 },
    { label: 'Ideas B', x: -28, y: -6 },
    { label: 'Far corner', x: 44, y: 44 },
  ];

  const debug = createDebugMenu({
    restart,
    isPaused: () => paused,
    setPaused: (p) => {
      paused = p;
    },
    getSpeed: () => simSpeed,
    setSpeed: (s) => {
      simSpeed = s;
    },
    teleportTo: (x, y) => {
      field.player.pos = { x, y };
    },
    getTeleports: () => teleports,
    applyTestStatus: (statusId) => {
      field.pipe.resolveEvent(field.world, statusApplyEvent({ sourceId: 'debug', targetId: 'player', statusId }));
    },
    applyTestDamage: (amount) => {
      field.pipe.resolveEvent(field.world, damageEvent({ sourceId: 'debug', targetId: 'player', damageType: 'physical', amount }));
    },
    killPlayer: () => {
      field.pipe.resolveEvent(field.world, damageEvent({ sourceId: 'debug', targetId: 'player', damageType: 'physical', amount: 99999 }));
    },
    killTargets: () => {
      for (const t of field.targets) {
        if (t.alive) field.pipe.resolveEvent(field.world, damageEvent({ sourceId: 'debug', targetId: t.id, damageType: 'physical', amount: 99999 }));
      }
    },
    getView: () => currentView(),
  });

  function toggleDebug(): void {
    debug.toggle();
  }

  let last = performance.now();
  let acc = 0;

  function frame(now: number): void {
    acc += Math.min(100, now - last) * simSpeed;
    last = now;

    // Cap catch-up work per frame even at high debug speeds.
    let steps = 0;
    const maxSteps = 30 * Math.max(1, simSpeed);
    while (acc >= FIXED_STEP_MS && steps < maxSteps) {
      acc -= FIXED_STEP_MS;
      steps++;
      stepOnce(currentCommand());
    }
    if (steps > 0 && acc > FIXED_STEP_MS) acc %= FIXED_STEP_MS;

    try {
      const view = currentView();
      applyView(view);
      renderer.render(view);
      debug.refresh();
    } catch (err) {
      showNotice(`Ошибка рендера: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    requestAnimationFrame(frame);
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === '`' || e.key === 'F3') {
      e.preventDefault();
      toggleDebug();
      return;
    }
    if (e.key === 'p' || e.key === 'P') {
      paused = !paused;
      return;
    }
    kb.onKeyDown(e.key);
    if (e.key === 'r' || e.key === 'R') restart();
  });
  window.addEventListener('keyup', (e) => kb.onKeyUp(e.key));
  window.addEventListener('resize', () => renderer.resize());

  const overlayEl = document.getElementById('overlay');
  if (overlayEl) {
    overlayEl.style.pointerEvents = 'auto';
    overlayEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      restart();
    });
  }
  touch.onTap(() => {
    if (field.flags.playerDead || field.flags.won) restart();
  });

  // Debug handle (console + automated visual checks): the live session is exposed
  // read/write so tests can force patterns, teleport, or tweak boss hp.
  (window as unknown as { __pd?: { get field(): FieldSession; restart(): void } }).__pd = {
    get field(): FieldSession {
      return field;
    },
    restart,
  };

  // Silence unused warnings for data used only by tests/debug.
  void FIELD_ZONES;

  renderer.resize();
  requestAnimationFrame(frame);
}
