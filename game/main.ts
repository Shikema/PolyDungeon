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
  setMapSessionChunkLoadRadius,
  stepMapSession,
  teleportMapSession,
  type MapSession,
} from './map-session.js';
import { loadMapSessionJSON, mapSessionToJSON } from './map-persistence.js';
import { mapSessionView } from './map-view.js';
import { mapLoadRadiusForCamera } from './chunk-loading.js';
import { createRenderer3D, type RendererQualityProfile } from './render/renderer3d.js';
import { createDebugMenu, type TeleportTarget } from './debug-menu.js';
import { FIXED_STEP_MS } from '../engine/sim/simulation.js';
import type { ViewState } from './view-state.js';
import type { InputCommand } from '../engine/sim/input.js';
import { statusApplyEvent, statusRemoveEvent, damageEvent } from '../engine/core/events.js';
import { sanitizeTimeScale, scaleElapsedTime } from './simulation-clock.js';
import { getRunRoomTeleports, MAP_TELEPORTS } from './content/map.js';
import { MANUAL_DEBUG_ACTOR_BUTTONS } from './content/manual.js';
import { summonMapDebugActor } from './map-debug.js';
import { clearMapDeformation, raiseMapDeformation } from './map-manual-deformation.js';
import type { BossController } from '../engine/sim/boss.js';
import { applyTerrainAction, type TerrainAction } from './terrain-controls.js';
import { createStressRoom } from './map-stress.js';
import { createPerformanceMonitor, type PerformanceTelemetry } from './performance.js';
import type { StressRoomOptions } from './content/stress.js';
import { chooseRoomReward, chooseRunDoor, createReleaseRunSession, createRunSession, stepRunSession } from './run-session.js';
import { pendingRunRoomReward, type RunDoorDirection } from './run-state.js';
import { createMainMenu, createStatChoiceController, type HeroSelection, type MainMenuController } from './menu.js';
import { createRoomRewardController } from './room-reward-ui.js';
import { createDeathMenu } from './death-menu.js';
import { ensureMapSessionDeathLog } from './death-log.js';
import {
  applyHeroClassToSession,
  chooseSessionStat,
  ensureSessionHeroProgression,
  heroProgressionView,
} from './hero-session.js';
import type { HeroClassId } from '../engine/core/hero_abilities.js';
import type { HeroStatId } from '../engine/core/hero_progression.js';
import { saveHeroMetaProfile } from './content/hero-classes.js';
import {
  loadGameSettings,
  noFlashing,
  saveGameSettings,
  type GameSettings,
} from './settings.js';
import { createBrowserFeedback } from './feedback.js';
import { createPlayerHudUI } from './player-hud-ui.js';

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
      'position:fixed;left:50%;bottom:78px;transform:translateX(-50%);z-index:99;' +
      'width:max-content;max-width:min(560px,82vw);padding:6px 10px;border-radius:7px;' +
      'font:11px/1.35 monospace;white-space:pre-wrap;word-break:break-word;pointer-events:none;' +
      'box-shadow:0 3px 14px #0008;';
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

  let session: MapSession = createRunSession();
  /** The normal session is retained while the isolated debug stress session is active. */
  let normalSession: MapSession | null = null;
  let gameplayActive = false;
  let menuResumeActive = false;
  let runMode: 'test' | 'release' = 'release';
  let selectedHero: HeroSelection | undefined;
  let menu: MainMenuController | undefined;
  let deathMenu: ReturnType<typeof createDeathMenu> | undefined;
  let deathHeroSelection = false;
  const frameMonitor = createPerformanceMonitor();
  let lastFrameAt: number | undefined;
  let paused = false;
  let simSpeed = 1;
  let last = performance.now();
  let acc = 0;
  let settings: GameSettings = loadGameSettings();
  const feedback = createBrowserFeedback(() => settings);

  function updateSettings(patch: Partial<GameSettings>): void {
    settings = { ...settings, ...patch };
    saveGameSettings(settings);
    feedback.play('ui');
  }

  interface RendererLike {
    resize(): void;
    render(v: ViewState): void;
    setCameraDistance(distance: number): void;
    getCameraDistance(): number;
    getCameraPosition(): { x: number; y: number; z: number };
    setQualityProfile(profile: RendererQualityProfile): void;
    getQualityProfile(): RendererQualityProfile;
  }
  // Always use the Three.js renderer, including on touch devices. Touch controls
  // are independent of the renderer. If WebGL initialization fails, the outer
  // startup handler reports the error instead of silently switching to Canvas2D.
  const renderer: RendererLike = createRenderer3D(canvas);

  const kb = new KeyboardInputAdapter({ actorId: 'player', dodgeKey: ' ' });
  const touch = createTouchControls({ actorId: 'player' });
  let touchDodgeRequested = false;

  function resetFrameState(): void {
    kb.clear();
    touchDodgeRequested = false;
    lastHud = '';
    paused = false;
    acc = 0;
    last = performance.now();
    lastFrameAt = undefined;
    frameMonitor.reset();
  }

  function exitStressRoom(): void {
    if (!session.stress) return;
    session = normalSession ?? createRunSession();
    normalSession = null;
    resetFrameState();
    showNotice('Debug stress room closed; the normal session was restored.', 'info');
  }

  function startStressRoom(options: StressRoomOptions = {}): boolean {
    if (session.stress) return true;
    const previous = session;
    try {
      const stress = createStressRoom(options);
      normalSession = previous;
      session = stress;
      resetFrameState();
      showNotice(`Debug stress room: ${stress.stress?.actorIds.length ?? 0} canonical full-AI enemies. Saving is disabled until you exit.`, 'info');
      return true;
    } catch (err) {
      normalSession = null;
      showNotice(`Не удалось запустить stress room: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  function performanceSnapshot(): PerformanceTelemetry {
    return frameMonitor.snapshot({
      actors: session.world.actors.size,
      enemies: session.targets.filter((target) => target.alive).length,
      projectiles: session.world.projectiles?.length ?? 0,
      aiControllers: session.aiControllers.size,
      stress: session.stress !== undefined,
    });
  }

  function currentCommand(): InputCommand {
    const k = kb.currentCommand();
    if (!touch.enabled) {
      return settings.invertControls
        ? { ...k, moveX: -k.moveX, moveY: -k.moveY }
        : k;
    }
    const t = touch.currentCommand();
    let x = k.moveX + t.moveX;
    let y = k.moveY + t.moveY;
    if (settings.invertControls) {
      x = -x;
      y = -y;
    }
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
  const playerHud = createPlayerHudUI();
  let lastHud = '';

  function hasSave(): boolean {
    try {
      return localStorage.getItem(SAVE_KEY) !== null || localStorage.getItem(LEGACY_SAVE_KEY) !== null;
    } catch {
      return false;
    }
  }

  function saveGame(): void {
    if (session.stress) {
      showNotice('Stress room is debug-only and is not saved. Exit it to preserve the normal v2 session.', 'info');
      return;
    }
    if (!session.player.components.heroAbilities) {
      showNotice('Сначала выберите класс в главном меню.', 'info');
      return;
    }
    try {
      saveHeroMetaProfile(session.heroUnlocks.profile);
      const json = mapSessionToJSON(session);
      localStorage.setItem(SAVE_KEY, json);
      localStorage.removeItem(LEGACY_SAVE_KEY);
      showNotice(`Сессия сохранена (v2, ${Math.round(json.length / 1024)} KB).`, 'info');
      menu?.refresh();
    } catch (err) {
      showNotice(`Не удалось сохранить сессию: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function openMenu(): void {
    menuResumeActive = gameplayActive;
    gameplayActive = false;
    acc = 0;
    menu?.open();
  }

  function resumeGame(): void {
    if (!menuResumeActive) return;
    menuResumeActive = false;
    gameplayActive = true;
    menu?.close();
    // Keep the paused flag and canonical session; only discard stale input/timing.
    kb.clear();
    touchDodgeRequested = false;
    acc = 0;
    last = performance.now();
    lastFrameAt = undefined;
  }

  function startRun(selection: HeroSelection, mode: 'test' | 'release' = 'release', seed?: number): void {
    const actualSeed = seed ?? (Date.now() >>> 0);
    session = mode === 'release'
      ? createReleaseRunSession({ seed: actualSeed })
      : createRunSession({ seed: actualSeed, mode: 'test' });
    selectedHero = { ...selection };
    runMode = mode;
    menuResumeActive = false;
    deathHeroSelection = false;
    deathMenu?.close();
    normalSession = null;
    applyHeroClassToSession(session, selection.classId, selection.subclassId, { reset: true });
    gameplayActive = true;
    menu?.close();
    resetFrameState();
    showNotice(`Забег начат: ${selection.classId}${selection.subclassId ? ` / ${selection.subclassId}` : ' / базовый класс'}.`, 'info');
  }

  function loadGame(): boolean {
    try {
      const json = localStorage.getItem(SAVE_KEY);
      const legacyJson = localStorage.getItem(LEGACY_SAVE_KEY);
      const source = json ?? legacyJson;
      if (!source) throw new Error('сохранённая сессия не найдена');
      if (session.stress) exitStressRoom();
      const result = loadMapSessionJSON(source);
      session = result.action === 'reset' ? createReleaseRunSession() : result.session;
      normalSession = null;
      if (!json && legacyJson) localStorage.removeItem(LEGACY_SAVE_KEY);
      lastHud = '';
      paused = false;
      acc = 0;
      last = performance.now();
      if (result.action === 'reset') {
        gameplayActive = false;
        menuResumeActive = false;
        menu?.open();
        menu?.showMessage('Сохранение версии 1 несовместимо с картой 2.5D. Выберите класс для нового забега.');
        showNotice('Сохранение версии 1 сброшено; начата новая сессия после выбора класса.', 'info');
        return true;
      }
      const hero = session.player.components.heroAbilities;
      if (!hero?.heroClass) {
        gameplayActive = false;
        menuResumeActive = false;
        menu?.open();
        menu?.showMessage('В сохранении нет выбранного класса. Выберите класс для продолжения.');
        return true;
      }
      selectedHero = {
        classId: hero.heroClass,
        ...(hero.subclassId !== undefined ? { subclassId: hero.subclassId } : {}),
      };
      runMode = session.run?.mode ?? runMode;
      ensureSessionHeroProgression(session);
      gameplayActive = true;
      menuResumeActive = false;
      deathHeroSelection = false;
      deathMenu?.close();
      menu?.close();
      showNotice('Сессия v2 загружена: карта, арены, класс и прогрессия восстановлены.', 'info');
      return true;
    } catch (err) {
      showNotice(`Не удалось загрузить сессию: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  function deleteSave(): void {
    try {
      localStorage.removeItem(SAVE_KEY);
      localStorage.removeItem(LEGACY_SAVE_KEY);
      showNotice('Сохранённый забег удалён. Достижения, счётчики и открытые сабклассы сохранены.', 'info');
      menu?.refresh();
    } catch (err) {
      showNotice(`Не удалось удалить сохранение: ${err instanceof Error ? err.message : String(err)}`);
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
    playerHud.update(view);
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
      if (gameplayActive && session.flags.playerDead) overlay.textContent = 'YOU DIED';
      else if (gameplayActive && session.flags.won) overlay.textContent = 'AREA CLEAR — tap here / R to restart.';
      else overlay.textContent = '';
      overlay.style.display = overlay.textContent ? 'block' : 'none';
      overlay.style.pointerEvents = gameplayActive && session.flags.playerDead && deathMenu?.isOpen() ? 'none' : 'auto';
    }
  }

  function restart(seed?: number): void {
    const selection = selectedHero ?? menu?.getSelection();
    if (!selection) {
      openMenu();
      return;
    }
    startRun(selection, runMode, seed);
  }

  function restartSameHero(): void {
    deathHeroSelection = false;
    restart();
  }

  function chooseDifferentHero(): void {
    if (!session.flags.playerDead) return;
    deathHeroSelection = true;
    gameplayActive = false;
    menuResumeActive = false;
    acc = 0;
    // Keep the death dialog behind the hero picker. Starting a run closes both;
    // exiting the picker leaves the death dialog available underneath.
    menu?.open();
    menu?.showMessage('Выберите другого героя для нового забега.');
  }

  function exitToMenu(): void {
    deathHeroSelection = false;
    gameplayActive = false;
    menuResumeActive = false;
    acc = 0;
    deathMenu?.close();
    menu?.open();
    menu?.showMessage('Забег завершён. Выберите класс для нового забега.');
  }

  function syncDeathMenu(): void {
    if (!deathMenu) return;
    const show = gameplayActive && session.flags.playerDead && !menu?.isOpen() && !deathHeroSelection;
    if (show) {
      ensureMapSessionDeathLog(session);
      if (!deathMenu.isOpen()) deathMenu.open();
    } else if (!session.flags.playerDead || (!gameplayActive && !deathHeroSelection)) {
      deathMenu.close();
    }
    deathMenu.refresh();
  }

  function currentView(): ViewState {
    return mapSessionView(session, { noFlashing: noFlashing(settings) });
  }

  function updateChunkCoverage(): void {
    const terrain = session.main.chunkTerrain;
    if (!terrain || session.activeArenaId || session.stress) return;
    const aspect = window.innerWidth > 0 && window.innerHeight > 0
      ? window.innerWidth / window.innerHeight
      : 1;
    setMapSessionChunkLoadRadius(
      session,
      mapLoadRadiusForCamera(renderer.getCameraDistance(), aspect, terrain.manager.size),
    );
  }

  function activePatternController(): BossController | undefined {
    return activeMapPatternController(session);
  }

  function hasPendingStatChoice(): boolean {
    return (session.player.components.heroProgression?.pendingStatChoices.length ?? 0) > 0;
  }

  function hasPendingRoomReward(): boolean {
    return pendingRunRoomReward(session.run) !== undefined;
  }

  function hasPendingChoice(): boolean {
    return hasPendingStatChoice() || hasPendingRoomReward();
  }

  function stepOnce(cmd: InputCommand): void {
    if (!gameplayActive || menu?.isOpen() || deathMenu?.isOpen() || paused || session.flags.playerDead || session.flags.won) return;
    if (hasPendingChoice()) return;
    const previousPlayerHp = session.player.hp;
    stepRunSession(session, [cmd]);
    if (cmd.dodge) feedback.play('dodge');
    if (session.player.hp < previousPlayerHp) feedback.play('hit');
    kb.consumeDodge();
    touchDodgeRequested = false;
  }

  // ---------------------------------------------------------------------------
  // Debug menu
  // ---------------------------------------------------------------------------

  const canonicalTeleports: TeleportTarget[] = MAP_TELEPORTS.map((target) => ({ ...target }));
  function currentTeleports(): TeleportTarget[] {
    // The debug menu is created once, while the active session can later become a
    // run room or a canonical map. Resolve coordinates when the menu is queried.
    // A stress room returns to `normalSession`, so use that session's coordinates.
    const targetSession = session.stress ? normalSession ?? session : session;
    return targetSession.run ? getRunRoomTeleports() : canonicalTeleports;
  }

  const debug = createDebugMenu({
    restart,
    startStressRoom: () => { startStressRoom(); },
    exitStressRoom,
    getPerformance: performanceSnapshot,
    chooseRunDoor: (direction) => {
      const result = chooseRunDoor(session, direction);
      showNotice(result.ok ? `Entered ${result.presetId} · ${result.roomId}` : result.reason ?? 'Door is locked.', 'info');
    },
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
    getQualityProfile: () => renderer.getQualityProfile(),
    setQualityProfile: (profile) => renderer.setQualityProfile(profile),
    teleportTo: (x, y, _sceneId, arenaId) => {
      if (session.stress) exitStressRoom();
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
    getTeleports: () => currentTeleports(),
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
    const frameMs = lastFrameAt === undefined ? 0 : now - lastFrameAt;
    lastFrameAt = now;
    if (gameplayActive && !menu?.isOpen() && !deathMenu?.isOpen() && !hasPendingChoice()) acc += scaleElapsedTime(now - last, simSpeed);
    else acc = 0;
    last = now;

    let steps = 0;
    const simulationStarted = performance.now();
    const maxSteps = 30 * Math.max(1, simSpeed);
    while (acc >= FIXED_STEP_MS && steps < maxSteps && !hasPendingChoice() && !deathMenu?.isOpen()) {
      acc -= FIXED_STEP_MS;
      steps += 1;
      stepOnce(currentCommand());
    }
    if (hasPendingChoice() || deathMenu?.isOpen()) acc = 0;
    if (steps > 0 && acc > FIXED_STEP_MS) acc %= FIXED_STEP_MS;
    const simulationMs = performance.now() - simulationStarted;

    let viewMs = 0;
    let renderMs = 0;
    try {
      syncDeathMenu();
      updateChunkCoverage();
      const viewStarted = performance.now();
      const view = currentView();
      viewMs = performance.now() - viewStarted;
      const renderStarted = performance.now();
      applyView(view);
      renderer.render(view);
      debug.refresh(view);
      statChoices.refresh();
      roomRewardChoices.refresh();
      renderMs = performance.now() - renderStarted;
    } catch (err) {
      showNotice(`Ошибка рендера: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    frameMonitor.record({ frameMs, simulationMs, viewMs, renderMs, steps });
    requestAnimationFrame(frame);
  }

  window.addEventListener('keydown', (event) => {
    feedback.unlock();
    if (event.key === '`' || event.key === 'F3') {
      event.preventDefault();
      toggleDebug();
      return;
    }
    if (event.key === 'Escape' && deathMenu?.isOpen()) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      if (menu?.isOpen() && menuResumeActive) {
        event.preventDefault();
        resumeGame();
        return;
      }
      if (gameplayActive) {
        event.preventDefault();
        openMenu();
        return;
      }
    }
    if (menu?.isOpen() || deathMenu?.isOpen()) return;
    const terrainAction = TERRAIN_KEYS[event.key];
    const editing = event.target instanceof HTMLInputElement
      || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement;
    if (terrainAction && !editing && !session.activeArenaId && !session.stress) {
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
  window.addEventListener('pointerdown', () => feedback.unlock());
  window.addEventListener('resize', () => renderer.resize());

  const overlayEl = document.getElementById('overlay');
  if (overlayEl) {
    overlayEl.style.pointerEvents = 'auto';
    overlayEl.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      if (!gameplayActive) return;
      if (session.flags.playerDead) deathMenu?.open();
      else if (session.flags.won) restart();
    });
  }
  touch.onTap(() => {
    if (!gameplayActive) return;
    if (session.flags.playerDead) deathMenu?.open();
    else if (session.flags.won) restart();
  });
  touch.onDodge(() => {
    touchDodgeRequested = true;
  });

  menu = createMainMenu({
    onStart: (selection) => startRun(selection, deathHeroSelection ? runMode : 'release'),
    onContinue: () => {
      if (!loadGame()) menu?.showMessage('Не удалось продолжить: сохранение отсутствует или повреждено.');
    },
    onResume: resumeGame,
    canResume: () => menuResumeActive,
    onSave: saveGame,
    onLoad: () => { loadGame(); },
    onDeleteSave: deleteSave,
    hasSave,
    getQuality: () => renderer.getQualityProfile(),
    setQuality: (profile) => renderer.setQualityProfile(profile),
    getCameraDistance: () => renderer.getCameraDistance(),
    setCameraDistance: (distance) => renderer.setCameraDistance(distance),
    getSettings: () => settings,
    setSettings: updateSettings,
  });
  deathMenu = createDeathMenu({
    getLog: () => ensureMapSessionDeathLog(session),
    onSameHero: restartSameHero,
    onDifferentHero: chooseDifferentHero,
    onExit: exitToMenu,
  });
  const statChoices = createStatChoiceController(
    () => session,
    (stat) => {
      if (chooseSessionStat(session, stat)) saveGame();
    },
  );
  const roomRewardChoices = createRoomRewardController(
    () => session,
    (catalogId) => {
      const result = chooseRoomReward(session, catalogId);
      if (!result.ok) {
        showNotice(result.reason ?? 'Не удалось выбрать награду.', 'info');
        return;
      }
      kb.clear();
      touchDodgeRequested = false;
      acc = 0;
      // Saving remains explicit through the existing save controls. The claimed
      // room state is serialized with the run whenever the player saves.
    },
  );
  menu.open();

  // Console/browser-test handle for the replacement map and retained arenas.
  (window as unknown as {
    __pd?: {
      get session(): MapSession;
      restart(seed?: number): void;
      start(options?: { classId: HeroClassId; subclassId?: string; mode?: 'test' | 'release'; seed?: number }): boolean;
      openMenu(): void;
      chooseStat(stat: HeroStatId): boolean;
      chooseReward(catalogId: string): boolean;
      getProgression(): ReturnType<typeof heroProgressionView>;
      startStressRoom(options?: StressRoomOptions): boolean;
      exitStressRoom(): void;
      getPerformance(): PerformanceTelemetry;
      chooseDoor(direction: RunDoorDirection): boolean;
      goToArena(arenaId: 'boss' | 'elite'): void;
      leaveArena(): void;
      getView(): ViewState;
      getCameraDistance(): number;
      setCameraDistance(distance: number): void;
      getCameraPosition(): { x: number; y: number; z: number };
      setQualityProfile(profile: RendererQualityProfile): void;
      getQualityProfile(): RendererQualityProfile;
      getSettings(): GameSettings;
      setSettings(patch: Partial<GameSettings>): void;
      save(): void;
      load(): void;
      terrain(action: TerrainAction): boolean;
    };
  }).__pd = {
    get session(): MapSession {
      return session;
    },
    restart,
    start: (options) => {
      const selection = options
        ? {
            classId: options.classId,
            ...(options.subclassId !== undefined ? { subclassId: options.subclassId } : {}),
          }
        : menu?.getSelection() ?? selectedHero;
      if (!selection) {
        openMenu();
        return false;
      }
      startRun(selection, options?.mode ?? runMode, options?.seed);
      return true;
    },
    openMenu,
    chooseStat: (stat) => chooseSessionStat(session, stat),
    chooseReward: (catalogId) => chooseRoomReward(session, catalogId).ok,
    getProgression: () => heroProgressionView(session),
    startStressRoom,
    exitStressRoom,
    getPerformance: performanceSnapshot,
    chooseDoor: (direction) => chooseRunDoor(session, direction).ok,
    goToArena: (arenaId) => {
      if (session.stress) exitStressRoom();
      enterMapArena(session, arenaId);
    },
    leaveArena: () => {
      if (session.stress) exitStressRoom();
      else leaveMapArena(session);
    },
    getView: () => currentView(),
    getCameraDistance: () => renderer.getCameraDistance(),
    setCameraDistance: (distance: number) => renderer.setCameraDistance(distance),
    getCameraPosition: () => renderer.getCameraPosition(),
    setQualityProfile: (profile) => renderer.setQualityProfile(profile),
    getQualityProfile: () => renderer.getQualityProfile(),
    getSettings: () => ({ ...settings }),
    setSettings: updateSettings,
    save: saveGame,
    load: loadGame,
    terrain: (action) => applyTerrainAction(session, action).ok,
  };

  renderer.resize();
  updateChunkCoverage();
  requestAnimationFrame(frame);
}
