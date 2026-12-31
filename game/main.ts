// game/main.ts
// Browser entry point for the replacement multi-scene map. The simulation and scene
// runtime are DOM-free; this module only wires input, rendering, HUD and debug tools.

import { KeyboardInputAdapter } from '../engine/adapters/input-keyboard.js';
import { createTouchControls } from '../engine/adapters/input-touch.js';
import {
  createWorldSession,
  currentWorldScene,
  goToWorldScene,
  stepWorldSession,
  updateWorldChunks,
  type WorldSession,
} from './world.js';
import { worldSessionFromJSON, worldSessionToJSON } from './persistence.js';
import { worldSessionView } from './world-view.js';
import { createRenderer3D } from './render/renderer3d.js';
import { createDebugMenu, type TeleportTarget } from './debug-menu.js';
import { FIXED_STEP_MS } from '../engine/sim/simulation.js';
import { invalidateActorGrid } from '../engine/sim/collision.js';
import type { ViewState } from './view-state.js';
import type { InputCommand } from '../engine/sim/input.js';
import { statusApplyEvent, statusRemoveEvent, damageEvent } from '../engine/core/events.js';
import { sanitizeTimeScale, scaleElapsedTime } from './simulation-clock.js';
import { BOSS_ARENA_SPAWN, BOSS_COURT } from './content/field.js';
import { MANUAL_DEBUG_ACTOR_BUTTONS } from './content/manual.js';
import { summonDebugActor } from './debug-content.js';
import { clearManualDeformation, raiseManualDeformation } from './manual-deformation.js';
import { activeAttacks, type BossController } from '../engine/sim/boss.js';

const SAVE_KEY = 'polydungeon.session.v1';
const NOTICE_DURATION_MS = 5000;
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

  let session: WorldSession = createWorldSession();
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
      : 'WASD / arrows — move; Space — dodge in movement direction. Attack is automatic. R — restart. F3/` — debug / save / load.';
  }

  const hudRoot = document.querySelector('.hud');
  const hudMsg = document.getElementById('msg');
  const overlay = document.getElementById('overlay');
  let lastHud = '';

  function saveGame(): void {
    try {
      const json = worldSessionToJSON(session);
      localStorage.setItem(SAVE_KEY, json);
      showNotice(`Сессия сохранена (${Math.round(json.length / 1024)} KB).`, 'info');
    } catch (err) {
      showNotice(`Не удалось сохранить сессию: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function loadGame(): void {
    try {
      const json = localStorage.getItem(SAVE_KEY);
      if (!json) throw new Error('сохранённая сессия не найдена');
      session = worldSessionFromJSON(json);
      lastHud = '';
      paused = false;
      acc = 0;
      last = performance.now();
      showNotice('Сессия загружена: сцена, чанки и состояние актёров восстановлены.', 'info');
    } catch (err) {
      showNotice(`Не удалось загрузить сессию: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function saveStatus(): string {
    try {
      const json = localStorage.getItem(SAVE_KEY);
      return json ? `${Math.round(json.length / 1024)} KB` : 'empty';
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
    session = createWorldSession();
    kb.clear();
    touchDodgeRequested = false;
    lastHud = '';
    paused = false;
    acc = 0;
    last = performance.now();
  }

  function currentView(): ViewState {
    return worldSessionView(session);
  }

  function activeBossField() {
    return session.scenes.get(session.currentSceneId)?.field;
  }

  /** The legacy field controller wins; regular scenes use a live debug AI actor. */
  function activePatternController(): BossController | undefined {
    const field = activeBossField();
    if (field) return field.ctl;
    const scene = currentWorldScene(session);
    const controllers = [...scene.aiControllers.values()]
      .filter((controller) => scene.world.actors.has(controller.bossId));
    // Prefer the actor currently casting so several debug summons remain controllable;
    // otherwise use the most recently attached controller (the latest debug spawn).
    return controllers.find((controller) => activeAttacks(controller).length > 0) ?? controllers.at(-1);
  }

  function stepOnce(cmd: InputCommand): void {
    if (paused || session.flags.playerDead || session.flags.won) return;
    stepWorldSession(session, [cmd]);
    kb.consumeDodge();
    touchDodgeRequested = false;
  }

  // ---------------------------------------------------------------------------
  // Debug menu
  // ---------------------------------------------------------------------------

  const teleports: TeleportTarget[] = [
    { label: 'Hub spawn', x: 0, y: 8, sceneId: 'hub' },
    { label: 'Hub training portal', x: -10, y: 0, sceneId: 'hub' },
    { label: 'Hub trial portal', x: 10, y: 0, sceneId: 'hub' },
    { label: 'Hub boss portal', x: 0, y: 0, sceneId: 'hub' },
    { label: 'Hub elite portal', x: 10, y: -8, sceneId: 'hub' },
    { label: 'Hub manual portal', x: 0, y: -8, sceneId: 'hub' },
    { label: 'Training chill', x: -7, y: -6, sceneId: 'training' },
    { label: 'Training burn', x: 7, y: -6, sceneId: 'training' },
    { label: 'Training status practice', x: 0, y: 9, sceneId: 'training' },
    { label: 'Manual test range', x: -20, y: 16, sceneId: 'manual' },
    { label: 'Manual summon pad', x: -18, y: -10, sceneId: 'manual' },
    { label: 'Manual deformation bay', x: -20, y: 1, sceneId: 'manual' },
    { label: 'Manual ember skill pad', x: -22, y: -20, sceneId: 'manual' },
    { label: 'Manual frost skill pad', x: -15, y: -20, sceneId: 'manual' },
    { label: 'Manual chill', x: -12, y: 14, sceneId: 'manual' },
    { label: 'Manual burn', x: 0, y: 14, sceneId: 'manual' },
    { label: 'Manual damage/safe', x: 12, y: 2, sceneId: 'manual' },
    { label: 'Trial danger', x: 10, y: 0, sceneId: 'trial' },
    { label: 'Trial safe', x: 4, y: 0, sceneId: 'trial' },
    { label: 'Boss arena spawn', x: BOSS_ARENA_SPAWN.x, y: BOSS_ARENA_SPAWN.y, sceneId: 'boss' },
    { label: 'Boss court', x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y, sceneId: 'boss' },
    { label: 'Elite arena spawn', x: BOSS_ARENA_SPAWN.x, y: BOSS_ARENA_SPAWN.y, sceneId: 'elite' },
    { label: 'Elite court', x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y, sceneId: 'elite' },
    { label: 'Far corner', x: 18, y: 12, sceneId: 'hub' },
  ];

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
    teleportTo: (x, y, sceneId) => {
      if (sceneId && sceneId !== session.currentSceneId) goToWorldScene(session, sceneId);
      session.player.pos = { x, y };
      invalidateActorGrid(session.world);
      session.player.vel = { x: 0, y: 0 };
      updateWorldChunks(session);
      // A debug teleport onto a portal is an explicit request to use it. Normal
      // portal transitions still use the runtime's no-bounce guard.
      session.runtime.state.portalConsumed = false;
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
      const result = summonDebugActor(session, defId);
      if (!result.ok) showNotice(`Не удалось призвать: ${result.reason ?? 'unknown error'}`);
      else showNotice(`Призван ${result.id}.`, 'info');
    },
    deformManual: () => {
      const result = raiseManualDeformation(session);
      if (!result.ok) showNotice(`Деформация недоступна: ${result.reason ?? 'unknown error'}`);
      else showNotice(`Временная стена поднята (${result.ids?.length ?? 0} блоков, TTL 1.8 с).`, 'info');
    },
    clearManualDeformation: () => {
      const result = clearManualDeformation(session);
      if (!result.ok) showNotice(`Деформация недоступна: ${result.reason ?? 'unknown error'}`);
      else showNotice(`Деформация очищена (${result.removed ?? 0} блоков).`, 'info');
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

  // Console and browser-test handle. `session` exposes the active scene and world;
  // `goToScene` is useful for deterministic visual probes.
  (window as unknown as {
    __pd?: {
      get session(): WorldSession;
      restart(): void;
      goToScene(sceneId: string): void;
      getView(): ViewState;
      getCameraDistance(): number;
      setCameraDistance(distance: number): void;
      getCameraPosition(): { x: number; y: number; z: number };
      save(): void;
      load(): void;
    };
  }).__pd = {
    get session(): WorldSession {
      return session;
    },
    restart,
    goToScene: (sceneId: string) => goToWorldScene(session, sceneId),
    getView: () => currentView(),
    getCameraDistance: () => renderer.getCameraDistance(),
    setCameraDistance: (distance: number) => renderer.setCameraDistance(distance),
    getCameraPosition: () => renderer.getCameraPosition(),
    save: saveGame,
    load: loadGame,
  };

  renderer.resize();
  requestAnimationFrame(frame);
}
