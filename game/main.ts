// game/main.ts
// Browser entry point for the replacement 2.5D map. Simulation and map runtime are
// DOM-free; this module only wires input, rendering, HUD, persistence and debug tools.

import { KeyboardInputAdapter } from '../engine/adapters/input-keyboard.js';
import { createTouchControls } from '../engine/adapters/input-touch.js';
import {
  activeMapPatternController,
  createMapSession,
  enterMapArena,
  leaveMapArena,
  stepMapSession,
  teleportMapSession,
  type MapSession,
} from './map-session.js';
import { loadMapSessionJSON, mapSessionToJSON } from './map-persistence.js';
import { mapSessionView } from './map-view.js';
import { createRenderer3D } from './render/renderer3d.js';
import { createDebugMenu, type TeleportTarget } from './debug-menu.js';
import { FIXED_STEP_MS } from '../engine/sim/simulation.js';
import type { ViewState } from './view-state.js';
import type { InputCommand } from '../engine/sim/input.js';
import { statusApplyEvent, statusRemoveEvent, damageEvent } from '../engine/core/events.js';
import { sanitizeTimeScale, scaleElapsedTime } from './simulation-clock.js';
import { MAP_TELEPORTS } from './content/map.js';
import { MANUAL_DEBUG_ACTOR_BUTTONS } from './content/manual.js';
import { summonMapDebugActor } from './map-debug.js';
import { clearMapDeformation, raiseMapDeformation } from './map-manual-deformation.js';
import type { BossController } from '../engine/sim/boss.js';
import { applyTerrainAction, type TerrainAction } from './terrain-controls.js';

const SAVE_KEY = 'polydungeon.session.v2';
const LEGACY_SAVE_KEY = 'polydungeon.session.v1';
const NOTICE_DURATION_MS = 5000;
const TERRAIN_KEYS: Partial<Record<string, TerrainAction>> = {
  ']': 'raise-chunk',
  '[': 'lower-chunk',
  '+': 'raise-cell',
  '=': 'raise-cell',
  '-': 'lower-cell',
  v: 'water-cell',
  V: 'water-cell',
  b: 'restore-cell',
  B: 'restore-cell',
};
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

// ---------------------------------------------------------------------------
// Visible diagnostics — never fail silently, but never trap game input either.
// ---------------------------------------------------------------------------

function showNotice(text: string, kind: 'error' | 'info' = 'error'): void {
  let el = document.getElementById('err');
  if (!el) {
    el = document.createElement('div');
    el.id = 'err';
    el.style.cssText =
      'position:fixed;left:8px;right:8px;bottom:64px;z-index:99;padding:10px 12px;border-radius:8px;' +
      'font:12px/1.4 monospace;white-space:pre-wrap;word-break:break-word;pointer-events:none;';
    document.body.appendChild(el);
  }
  // A diagnostic is not a modal. In particular, it must not become the target of
  // the global touch-pointer handler or prevent a click reaching the canvas.
  el.style.pointerEvents = 'none';
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
  el.style.background = kind === 'error' ? 'rgba(127,29,29,0.92)' : 'rgba(30,58,138,0.92)';
  el.style.border = kind === 'error' ? '1px solid #ef4444' : '1px solid #3b82f6';
  el.style.color = '#fff';
  el.textContent = text;
  el.style.display = 'block';

  if (noticeTimer !== undefined) clearTimeout(noticeTimer);
  const target = el;
  noticeTimer = setTimeout(() => {
    // A newer notice owns the banner; an older timer must not hide it.
    if (document.getElementById('err') !== target) return;
    target.style.display = 'none';
    target.textContent = '';
    noticeTimer = undefined;
  }, NOTICE_DURATION_MS);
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

  let session: MapSession = createMapSession();
  let paused = false;
  let simSpeed = 1;
  let last = performance.now();
  let acc = 0;

  interface RendererLike {
    resize(): void;
    render(v: ViewState): void;
    setCameraDistance(distance: number): void;
    getCameraDistance(): number;
    getCameraPosition(): { x: number; y: number; z: number };
  }
  // Always use the Three.js renderer, including on touch devices. Touch controls
  // are independent of the renderer. If WebGL initialization fails, the outer
  // startup handler reports the error instead of silently switching to Canvas2D.
  const renderer: RendererLike = createRenderer3D(canvas);

  const kb = new KeyboardInputAdapter({ actorId: 'player', dodgeKey: ' ' });
  const touch = createTouchControls({ actorId: 'player' });
  let touchDodgeRequested = false;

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
    return {
      actorId: 'player',
      moveX: x,
      moveY: y,
      ...(k.dodge === true || touchDodgeRequested ? { dodge: true } : {}),
    };
  }

  const hint = document.getElementById('hint');
  if (hint) {
    hint.textContent = touch.enabled
      ? 'Drag left — move; DODGE bottom-right — dodge in movement direction. Attack is automatic. ⚙ debug / save / load.'
      : 'WASD / arrows — move; Space — dodge. [ ] chunk height · -/+ cell height · V water · B restore. F3/` — debug.';
  }

  const hudRoot = document.querySelector('.hud');
  const hudMsg = document.getElementById('msg');
  const overlay = document.getElementById('overlay');
  let lastHud = '';

  function saveGame(): void {
    try {
      const json = mapSessionToJSON(session);
      localStorage.setItem(SAVE_KEY, json);
      localStorage.removeItem(LEGACY_SAVE_KEY);
      showNotice(`Сессия сохранена (v2, ${Math.round(json.length / 1024)} KB).`, 'info');
    } catch (err) {
      showNotice(`Не удалось сохранить сессию: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function loadGame(): void {
    try {
      const json = localStorage.getItem(SAVE_KEY);
      const legacyJson = localStorage.getItem(LEGACY_SAVE_KEY);
      const source = json ?? legacyJson;
      if (!source) throw new Error('сохранённая сессия не найдена');
      const result = loadMapSessionJSON(source);
      session = result.session;
      if (!json && legacyJson) localStorage.removeItem(LEGACY_SAVE_KEY);
      lastHud = '';
      paused = false;
      acc = 0;
      last = performance.now();
      if (result.action === 'reset') {
        showNotice('Сохранение версии 1 несовместимо с картой 2.5D. Оно сброшено; начата новая сессия.', 'info');
      } else {
        showNotice('Сессия v2 загружена: карта, арены и состояние актёров восстановлены.', 'info');
      }
    } catch (err) {
      showNotice(`Не удалось загрузить сессию: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function saveStatus(): string {
    try {
      const json = localStorage.getItem(SAVE_KEY);
      const legacyJson = localStorage.getItem(LEGACY_SAVE_KEY);
      if (json) return `${Math.round(json.length / 1024)} KB · v2`;
      if (legacyJson) return `${Math.round(legacyJson.length / 1024)} KB · v1 reset`;
      return 'empty';
    } catch {
      return 'unavailable';
    }
  }

  function applyView(view: ViewState): void {
    if (hudRoot) {
      const signature = view.hud.title + '|' + view.hud.lines.map((line) => line.join('=')).join('|');
      if (signature !== lastHud) {
        lastHud = signature;
        const title = document.createElement('div');
        title.className = 'hud-title';
        title.textContent = view.hud.title;
        const rows = view.hud.lines.map(([key, value]) => {
          const row = document.createElement('div');
          row.className = 'hud-line';
          row.dataset.hudKey = key;
          row.appendChild(document.createTextNode(`${key}: `));
          const bold = document.createElement('b');
          bold.textContent = value;
          row.appendChild(bold);
          return row;
        });
        // textContent keeps map/content labels inert while preserving the same HUD.
        hudRoot.replaceChildren(title, ...rows);
      }
    }
    if (hudMsg) hudMsg.textContent = view.hud.msg;

    if (overlay) {
      if (session.flags.playerDead) overlay.textContent = 'YOU DIED — tap here / R to restart.';
      else if (session.flags.won) overlay.textContent = 'AREA CLEAR — tap here / R to restart.';
      else overlay.textContent = '';
      overlay.style.display = overlay.textContent ? 'block' : 'none';
    }
  }

  function restart(): void {
    session = createMapSession();
    kb.clear();
    touchDodgeRequested = false;
    lastHud = '';
    paused = false;
    acc = 0;
    last = performance.now();
  }

  function currentView(): ViewState {
    return mapSessionView(session);
  }

  function activePatternController(): BossController | undefined {
    return activeMapPatternController(session);
  }

  function stepOnce(cmd: InputCommand): void {
    if (paused || session.flags.playerDead || session.flags.won) return;
    stepMapSession(session, [cmd]);
    kb.consumeDodge();
    touchDodgeRequested = false;
  }

  // ---------------------------------------------------------------------------
  // Debug menu
  // ---------------------------------------------------------------------------

  const teleports: TeleportTarget[] = MAP_TELEPORTS.map((target) => ({ ...target }));

  const debug = createDebugMenu({
    restart,
    save: saveGame,
    load: loadGame,
    getSaveStatus: saveStatus,
    isPaused: () => paused,
    setPaused: (p) => {
      paused = p;
    },
    getSpeed: () => simSpeed,
    setSpeed: (speed) => {
      simSpeed = sanitizeTimeScale(speed);
      // Do not carry a partial accumulator from the old rate into the new one.
      acc = 0;
      last = performance.now();
    },
    getCameraDistance: () => renderer.getCameraDistance(),
    setCameraDistance: (distance) => renderer.setCameraDistance(distance),
    teleportTo: (x, y, _sceneId, arenaId) => {
      if (arenaId) {
        if (session.activeArenaId !== arenaId) {
          if (session.activeArenaId) leaveMapArena(session);
          enterMapArena(session, arenaId);
        }
      } else if (session.activeArenaId) {
        leaveMapArena(session);
      }
      teleportMapSession(session, { x, y });
    },
    getTeleports: () => teleports,
    getAi: () => {
      const controller = activePatternController();
      if (!controller) return undefined;
      return {
        actorId: controller.bossId,
        profile: controller.aiProfile,
        phase: controller.phaseLess ? 'elite · no boss phases' : controller.current,
        forcedMain: controller.forceNextPattern,
        forcedBackground: controller.forceNextParallelPattern,
        patterns: controller.defs.bossPatterns.all()
          .filter((pattern) =>
            (controller.patternIds === null || controller.patternIds.includes(pattern.id))
            && (controller.phaseLess || pattern.phases.includes(controller.current)),
          )
          .map((pattern) => ({
            id: pattern.id,
            label: pattern.id,
            parallel: pattern.parallel === true,
          })),
      };
    },
    forcePattern: (patternId, slot) => {
      const controller = activePatternController();
      const pattern = controller?.defs.bossPatterns.tryGet(patternId);
      const inPool = !!controller && (controller.patternIds === null || controller.patternIds.includes(patternId));
      if (!controller || !pattern || !inPool || (!controller.phaseLess && !pattern.phases.includes(controller.current))) {
        showNotice(controller?.phaseLess
          ? 'Этот pattern недоступен в сцене elite.'
          : 'Этот pattern недоступен в текущей фазе или сцене.', 'info');
        return;
      }
      if (slot === 'background' && (!controller.parallelThreats || pattern.parallel !== true)) {
        showNotice('Для background слота нужен parallel pattern и включённый parallel slot.', 'info');
        return;
      }
      if (slot === 'main' && pattern.parallel === true) {
        showNotice('Parallel pattern нельзя поставить в main слот.', 'info');
        return;
      }
      if (slot === 'main') controller.forceNextPattern = patternId;
      else controller.forceNextParallelPattern = patternId;
      showNotice(`Следующий ${slot === 'main' ? 'main' : 'background'} pattern: ${patternId}.`, 'info');
    },
    clearForcedPatterns: () => {
      const controller = activePatternController();
      if (!controller) return;
      controller.forceNextPattern = null;
      controller.forceNextParallelPattern = null;
      showNotice('Принудительные patterns очищены.', 'info');
    },
    getSummons: () => MANUAL_DEBUG_ACTOR_BUTTONS,
    summon: (defId) => {
      const result = summonMapDebugActor(session, defId);
      if (!result.ok) showNotice(`Не удалось призвать: ${result.reason ?? 'unknown error'}`);
      else showNotice(`Призван ${result.id}.`, 'info');
    },
    deformManual: () => {
      const result = raiseMapDeformation(session);
      if (!result.ok) showNotice(`Деформация недоступна: ${result.reason ?? 'unknown error'}`);
      else showNotice(`Временная стена поднята (${result.ids?.length ?? 0} блоков, TTL 1.8 с).`, 'info');
    },
    clearManualDeformation: () => {
      const result = clearMapDeformation(session);
      if (!result.ok) showNotice(`Деформация недоступна: ${result.reason ?? 'unknown error'}`);
      else showNotice(`Деформация очищена (${result.removed ?? 0} блоков).`, 'info');
    },
    applyTerrain: (action) => {
      const result = applyTerrainAction(session, action);
      if (!result.ok) showNotice(result.reason ?? 'Chunk terrain command is unavailable.', 'info');
      else showNotice(`Terrain: ${action} · ${result.selection?.chunkId ?? ''}/${result.selection?.cell.id ?? ''}`, 'info');
    },
    applyTestStatus: (statusId, source = 'debug') => {
      let sourceId: string = source;
      let targetId = 'player';
      if (statusId === 'cursed' || statusId === 'blessed') {
        if (source === 'player') {
          sourceId = 'player';
          targetId = statusId === 'blessed'
            ? 'player'
            : session.targets.find((target) => target.alive && session.world.actors.get(target.id) === target)?.id ?? '';
        } else if (source === 'enemy') {
          const enemy = session.targets.find((target) => target.alive && target.team === 'enemy' && session.world.actors.get(target.id) === target);
          if (!enemy) {
            showNotice('Нет живого врага для debug-источника.', 'info');
            return;
          }
          sourceId = enemy.id;
          targetId = 'player';
        }
      }
      if (!sourceId || !targetId) {
        showNotice('Нет живой цели для debug-статуса.', 'info');
        return;
      }
      session.pipe.resolveEvent(session.world, statusApplyEvent({ sourceId, targetId, statusId }));
    },
    clearTestStatuses: () => {
      const statuses = (session.player.components.statuses ?? []).filter((status) => status.remainingMs > 0);
      for (const status of statuses) {
        session.pipe.resolveEvent(session.world, statusRemoveEvent({
          sourceId: 'debug',
          targetId: 'player',
          statusId: status.statusId,
        }));
      }
    },
    applyTestDamage: (amount, damageType = 'physical', target = 'player') => {
      let targetId = 'player';
      if (target === 'enemy') {
        const enemy = session.targets.find((candidate) =>
          candidate.alive
          && candidate.team === 'enemy'
          && session.world.actors.get(candidate.id) === candidate,
        );
        if (!enemy) {
          showNotice('Нет живой цели для debug-урона.', 'info');
          return;
        }
        targetId = enemy.id;
      }
      session.pipe.resolveEvent(session.world, damageEvent({ sourceId: 'debug', targetId, damageType, amount }));
    },
    killPlayer: () => {
      session.pipe.resolveEvent(session.world, damageEvent({ sourceId: 'debug', targetId: 'player', damageType: 'physical', amount: 99999 }));
    },
    killTargets: () => {
      for (const target of session.targets) {
        if (target.alive && session.world.actors.get(target.id) === target) {
          session.pipe.resolveEvent(session.world, damageEvent({ sourceId: 'debug', targetId: target.id, damageType: 'physical', amount: 99999 }));
        }
      }
    },
    getView: () => currentView(),
  });

  function toggleDebug(): void {
    debug.toggle();
  }

  function frame(now: number): void {
    acc += scaleElapsedTime(now - last, simSpeed);
    last = now;

    let steps = 0;
    const maxSteps = 30 * Math.max(1, simSpeed);
    while (acc >= FIXED_STEP_MS && steps < maxSteps) {
      acc -= FIXED_STEP_MS;
      steps += 1;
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

  window.addEventListener('keydown', (event) => {
    if (event.key === '`' || event.key === 'F3') {
      event.preventDefault();
      toggleDebug();
      return;
    }
    const terrainAction = TERRAIN_KEYS[event.key];
    const editing = event.target instanceof HTMLInputElement
      || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement;
    if (terrainAction && !editing && !session.activeArenaId) {
      event.preventDefault();
      const result = applyTerrainAction(session, terrainAction);
      if (!result.ok) showNotice(result.reason ?? 'Chunk terrain command is unavailable.', 'info');
      return;
    }
    if (event.key === 'p' || event.key === 'P') {
      paused = !paused;
      return;
    }
    if (event.key === ' ' || event.key === 'Spacebar') event.preventDefault();
    kb.onKeyDown(event.key);
    if (event.key === 'r' || event.key === 'R') restart();
  });
  window.addEventListener('keyup', (event) => kb.onKeyUp(event.key));
  window.addEventListener('resize', () => renderer.resize());

  const overlayEl = document.getElementById('overlay');
  if (overlayEl) {
    overlayEl.style.pointerEvents = 'auto';
    overlayEl.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      restart();
    });
  }
  touch.onTap(() => {
    if (session.flags.playerDead || session.flags.won) restart();
  });
  touch.onDodge(() => {
    touchDodgeRequested = true;
  });

  // Console/browser-test handle for the replacement map and retained arenas.
  (window as unknown as {
    __pd?: {
      get session(): MapSession;
      restart(): void;
      goToArena(arenaId: 'boss' | 'elite'): void;
      leaveArena(): void;
      getView(): ViewState;
      getCameraDistance(): number;
      setCameraDistance(distance: number): void;
      getCameraPosition(): { x: number; y: number; z: number };
      save(): void;
      load(): void;
      terrain(action: TerrainAction): boolean;
    };
  }).__pd = {
    get session(): MapSession {
      return session;
    },
    restart,
    goToArena: (arenaId) => enterMapArena(session, arenaId),
    leaveArena: () => leaveMapArena(session),
    getView: () => currentView(),
    getCameraDistance: () => renderer.getCameraDistance(),
    setCameraDistance: (distance: number) => renderer.setCameraDistance(distance),
    getCameraPosition: () => renderer.getCameraPosition(),
    save: saveGame,
    load: loadGame,
    terrain: (action) => applyTerrainAction(session, action).ok,
  };

  renderer.resize();
  requestAnimationFrame(frame);
}
