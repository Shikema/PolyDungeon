// Browser smoke for the replacement 2.5D map and retained boss/elite arenas.
// Run: npm run test:browser (requires Playwright Chromium).

import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4179;
const failures = [];
const ok = (condition, label) => {
  if (!condition) failures.push(label);
  console.log(`${condition ? 'ok  ' : 'FAIL'} - ${label}`);
};

const server = spawn('node', ['scripts/serve.mjs'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore',
});
await new Promise((resolve) => setTimeout(resolve, 600));

async function openDebug(page) {
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent.includes('DEBUG'));
    button?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  await page.waitForTimeout(100);
}

async function debugClick(page, text) {
  await page.evaluate((wanted) => {
    const button = [...document.querySelectorAll('#debug-menu button')]
      .find((item) => item.textContent.includes(wanted));
    button?.click();
  }, text);
  await page.waitForTimeout(180);
}

try {
  // PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH allows a locally provided Chromium build
  // when the Playwright browser cache/CDN is unavailable in the sandbox.
  const browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {}),
  });
  const page = await browser.newPage({ viewport: { width: 420, height: 860 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  const boot = await page.evaluate(() => ({
    hud: document.querySelector('.hud')?.textContent ?? '',
    canvasW: document.getElementById('game')?.width ?? 0,
    canvasH: document.getElementById('game')?.height ?? 0,
    error: document.getElementById('err')?.textContent ?? '',
    hasSession: !!window.__pd?.session,
    hasLegacyScenes: 'scenes' in (window.__pd?.session ?? {}),
  }));
  ok(errors.length === 0, `no page/console errors${errors.length ? ` (${errors.join(' | ')})` : ''}`);
  ok(boot.hasSession && !boot.hasLegacyScenes, 'browser boots the replacement session without legacy scenes');
  ok(boot.hud.includes('POLYDUNGEON') && boot.hud.includes('2.5D CHUNK MAP'), 'HUD identifies the replacement map');
  ok(boot.canvasW > 0 && boot.canvasH > 0, 'canvas has non-zero size');
  ok(!boot.error.includes('Ошибка запуска'), 'no startup error banner');

  const menuBoot = await page.evaluate(() => ({
    classes: [...document.querySelectorAll('#class-list .class-card')].map((card) => card.textContent ?? ''),
    startDisabled: document.getElementById('menu-start')?.disabled ?? true,
    deleteLabel: document.getElementById('menu-delete')?.textContent ?? '',
    resumeHidden: document.getElementById('menu-resume')?.hidden ?? true,
  }));
  ok(menuBoot.classes.length === 4
    && ['Воин', 'Вор', 'Маг', 'Демонолог'].every((name) => menuBoot.classes.some((text) => text.includes(name)))
    && menuBoot.startDisabled && menuBoot.deleteLabel === 'Удалить сохранение' && menuBoot.resumeHidden,
  'pregame menu offers four broad classes and the required controls before selection');
  const menuFits = await page.evaluate(() => {
    const card = document.querySelector('.menu-card');
    const screen = document.querySelector('.menu-screen');
    return !!card && !!screen && card.scrollHeight <= card.clientHeight
      && screen.scrollHeight <= window.innerHeight;
  });
  ok(menuFits, 'pregame menu fits one screen without card or page scrolling');

  await page.evaluate(() => {
    const card = [...document.querySelectorAll('#class-list .class-card')]
      .find((candidate) => candidate.textContent?.includes('Воин'));
    card?.click();
  });
  const subclassMenu = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#subclass-list .subclass-card')];
    return {
      count: cards.length,
      locked: cards.filter((card) => card.disabled).length,
      baseEnabled: cards.some((card) => !card.disabled && card.textContent?.includes('Берсерк')),
      progressHint: cards.some((card) => card.disabled && card.textContent?.includes('Убийства: 0/2')),
      startDisabled: document.getElementById('menu-start')?.disabled ?? true,
    };
  });
  ok(subclassMenu.count === 4 && subclassMenu.locked === 4 && !subclassMenu.baseEnabled
    && subclassMenu.progressHint && !subclassMenu.startDisabled,
  'class selection starts base-only while every subclass remains locked behind unique encounters');

  await page.evaluate(() => document.getElementById('menu-settings')?.click());
  const settingsVisible = await page.evaluate(() => !document.getElementById('menu-settings-view')?.hidden);
  const preferences = await page.evaluate(() => {
    const audio = document.getElementById('menu-audio');
    const haptics = document.getElementById('menu-haptics');
    const invert = document.getElementById('menu-invert-controls');
    const flashing = document.getElementById('menu-flashing');
    if (!(audio instanceof HTMLInputElement) || !(haptics instanceof HTMLInputElement)
      || !(invert instanceof HTMLSelectElement) || !(flashing instanceof HTMLSelectElement)) return { found: false };
    audio.checked = false;
    haptics.checked = false;
    invert.value = 'inverted';
    flashing.value = 'no-flashing';
    for (const control of [audio, haptics, invert, flashing]) control.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      found: true,
      settings: window.__pd?.getSettings(),
      stored: localStorage.getItem('polydungeon.settings.v1'),
    };
  });
  ok(preferences.found && preferences.settings?.audio === false && preferences.settings?.haptics === false
    && preferences.settings?.invertControls === true && preferences.settings?.flashing === 'no-flashing'
    && preferences.stored?.includes('no-flashing'),
  'audio, haptics, inverted input and no-flashing preferences update and persist');
  await page.evaluate(() => window.__pd?.setSettings({ audio: true, haptics: true, invertControls: false, flashing: 'normal' }));
  await page.evaluate(() => document.querySelector('#menu-settings-view [data-menu-back]')?.click());
  await page.evaluate(() => document.getElementById('menu-reference')?.click());
  const referenceText = await page.evaluate(() => document.getElementById('reference-content')?.textContent ?? '');
  await page.evaluate(() => document.querySelector('#menu-reference-view [data-menu-back]')?.click());
  ok(settingsVisible && referenceText.includes('XP') && referenceText.includes('Трансцендент'),
    'settings and reference controls open their respective menu views');

  await page.evaluate(() => document.getElementById('menu-start')?.click());
  const menuStarted = await page.evaluate(() => ({
    mode: window.__pd?.session.run?.mode,
    hidden: document.getElementById('main-menu')?.hidden,
    subclassId: window.__pd?.session.player.components.heroAbilities?.subclassId ?? null,
  }));
  ok(menuStarted.mode === 'release' && menuStarted.hidden === true && menuStarted.subclassId === null,
    '«В бой!» starts the selected base class in release mode without a subclass');

  await page.evaluate(() => { window.__menuSession = window.__pd.session; });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('main-menu')?.hidden === false);
  const resumeVisible = await page.evaluate(() => document.getElementById('menu-resume')?.hidden === false);
  await page.evaluate(() => document.getElementById('menu-resume')?.click());
  const resumed = await page.evaluate(() => ({
    same: window.__pd.session === window.__menuSession,
    hidden: document.getElementById('main-menu')?.hidden,
  }));
  ok(resumeVisible && resumed.same && resumed.hidden === true, 'Escape and resume return to the exact unsaved run');

  const started = await page.evaluate(() => window.__pd?.start({
    classId: 'warrior', mode: 'test', seed: 42,
  }));
  ok(started === true, 'browser starts gameplay after an explicit base-class selection');
  const playerHud = await page.evaluate(() => {
    const view = window.__pd?.getView();
    const root = document.getElementById('player-hud');
    const canvas = document.getElementById('minimap-canvas');
    return {
      visible: root?.hidden === false,
      className: document.getElementById('player-class')?.textContent ?? '',
      hp: document.getElementById('player-hp-text')?.textContent ?? '',
      cooldownItems: document.querySelectorAll('#player-cooldowns .cooldown-item').length,
      expectedCooldowns: view?.playerPanel?.cooldowns.length ?? 0,
      minimapEnemies: view?.minimap?.enemies.length ?? 0,
      objective: document.getElementById('minimap-objective')?.textContent ?? '',
      canvasWidth: canvas?.width ?? 0,
    };
  });
  ok(playerHud.visible && playerHud.className.includes('Воин') && playerHud.hp.includes('/')
    && playerHud.cooldownItems === playerHud.expectedCooldowns && playerHud.cooldownItems >= 2
    && playerHud.minimapEnemies > 0 && playerHud.objective.length > 0 && playerHud.canvasWidth > 0,
  'player panel, minimap and ability/dodge radial controls render from canonical view data');

  const oldHudLayout = await page.evaluate(() => {
    const hero = document.getElementById('player-panel')?.getBoundingClientRect();
    const minimap = document.querySelector('.minimap-panel')?.getBoundingClientRect();
    return {
      heroLeft: hero?.left ?? 0,
      minimapLeft: minimap?.left ?? 0,
      passives: document.querySelectorAll('#player-passives .passive-item').length,
      dps: document.getElementById('player-dps')?.textContent ?? '',
      buttons: [...document.querySelectorAll('#player-hud button')].map((button) => ({
        ability: button.getAttribute('data-ability-id') ?? button.getAttribute('data-passive-id'),
        ringText: button.querySelector('.cooldown-ring')?.textContent?.trim() ?? '',
        svg: !!button.querySelector('svg'),
      })),
      legacyDisplay: getComputedStyle(document.querySelector('.hud')).display,
    };
  });
  ok(oldHudLayout.heroLeft < oldHudLayout.minimapLeft && oldHudLayout.passives > 0
    && oldHudLayout.dps === '—' && oldHudLayout.buttons.length > 0
    && oldHudLayout.buttons.every((button) => button.ability && button.svg && button.ringText === '')
    && oldHudLayout.legacyDisplay === 'none',
  'old-HUD-inspired panels replace the legacy HUD with icon-only ability information buttons');

  const abilityPopup = await page.evaluate(() => {
    const read = () => ({
      hidden: document.getElementById('ability-description')?.hidden,
      title: document.getElementById('ability-description-title')?.textContent ?? '',
      text: document.getElementById('ability-description-content')?.textContent ?? '',
    });
    document.querySelector('#player-passives .passive-item')?.click();
    const passive = read();
    document.getElementById('ability-description-close')?.click();
    document.querySelector('#player-cooldowns .cooldown-item')?.click();
    const cooldown = read();
    document.getElementById('ability-description-close')?.click();
    return { passive, cooldown };
  });
  ok(!abilityPopup.passive.hidden && !abilityPopup.cooldown.hidden
    && abilityPopup.passive.title.length > 0 && abilityPopup.cooldown.title.length > 0
    && abilityPopup.passive.text.length > abilityPopup.passive.title.length
    && abilityPopup.cooldown.text.length > abilityPopup.cooldown.title.length,
  'clicking passive and cooldown abilities opens their description popup');

  await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForFunction(() => window.innerWidth === 320);
  const narrowHud = await page.evaluate(() => {
    const root = document.getElementById('player-hud')?.getBoundingClientRect();
    const minimap = document.querySelector('.minimap-panel')?.getBoundingClientRect();
    const debug = [...document.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('DEBUG'))?.getBoundingClientRect();
    const overlaps = !!minimap && !!debug && !(debug.right <= minimap.left || debug.left >= minimap.right
      || debug.bottom <= minimap.top || debug.top >= minimap.bottom);
    const legacyOverlap = !!minimap && [...document.querySelectorAll('.hud-line')].some((line) => {
      if (getComputedStyle(line).display === 'none') return false;
      const rect = line.getBoundingClientRect();
      return !(rect.right <= minimap.left || rect.left >= minimap.right
        || rect.bottom <= minimap.top || rect.top >= minimap.bottom);
    });
    return {
      documentWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      rootRight: root?.right ?? 0,
      debugOverlap: overlaps,
      legacyOverlap,
    };
  });
  ok(narrowHud.documentWidth <= narrowHud.innerWidth && narrowHud.rootRight <= narrowHud.innerWidth
    && !narrowHud.debugOverlap && !narrowHud.legacyOverlap,
  'player HUD and minimap fit a narrow viewport without overflow or HUD overlap');
  await page.setViewportSize({ width: 420, height: 860 });
  await page.waitForFunction(() => window.innerWidth === 420);

  const noFlashingView = await page.evaluate(() => {
    window.__pd?.setSettings({ flashing: 'no-flashing' });
    const view = window.__pd?.getView();
    const result = {
      mode: view?.flashing,
      flag: view?.noFlashing,
      pulses: view?.actors.map((actor) => actor.pulse ?? 0) ?? [],
      zones: view?.zones.length ?? 0,
      hint: view?.hud.msg ?? '',
    };
    window.__pd?.setSettings({ flashing: 'normal' });
    return result;
  });
  ok(noFlashingView.mode === 'no-flashing' && noFlashingView.flag === true
    && noFlashingView.pulses.every((pulse) => pulse === 0) && noFlashingView.zones > 0,
  'no-flashing keeps static zones and hints while removing actor pulses');

  await openDebug(page);
  const camera = await page.evaluate(() => {
    const input = document.querySelector('input[data-debug-camera-distance]');
    if (!(input instanceof HTMLInputElement) || !window.__pd) return { found: false };
    const before = window.__pd.getCameraDistance();
    input.value = '2.5';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const far = window.__pd.getCameraDistance();
    input.value = String(before);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return { found: true, before, far, restored: window.__pd.getCameraDistance() };
  });
  ok(camera.found && camera.before === 0.9 && camera.far === 2.5 && camera.restored === camera.before,
    'camera slider changes and restores distance');

  const terrain = await page.evaluate(() => window.__pd.getView().zones
    .filter((zone) => zone.color === 'pit')
    .map((zone) => ({ depth: zone.depth, label: zone.label, liquid: zone.liquid })));
  ok(terrain.length === 1 && terrain[0].depth === 2 && terrain[0].label === ''
    && terrain[0].liquid?.kind === 'water' && terrain[0].liquid.surfaceElevation === -1,
  'the real test water pit exposes canonical recessed liquid metadata without a zone label');
  const waterLabels = await page.evaluate(() => (window.__pd.getView().labels ?? [])
    .filter((label) => /water/i.test(label.text))
    .map((label) => label.text));
  ok(waterLabels.length === 0, 'the water pit has no floating liquid-id or authored water label');

  const chunkBoot = await page.evaluate(() => ({
    chunks: window.__pd.session.chunkTerrain?.manager.chunks.size ?? 0,
    cells: window.__pd.session.map.segments.size,
    visible: window.__pd.getView().terrain?.length ?? 0,
    bounds: window.__pd.session.map.definition.bounds,
    chunkSize: window.__pd.session.map.definition.chunkSize,
    cellSize: window.__pd.session.map.definition.cellSize,
    pit: window.__pd.session.map.segments.get('test_water_pit')?.rect,
    spawn: window.__pd.session.content.spawn,
  }));
  ok(chunkBoot.chunks === 81 && chunkBoot.cells === 1296 && chunkBoot.visible > 0
    && chunkBoot.bounds.minX === -18 && chunkBoot.bounds.minY === -18
    && chunkBoot.bounds.maxX === 18 && chunkBoot.bounds.maxY === 18
    && chunkBoot.chunkSize === 4 && chunkBoot.cellSize === 1
    && chunkBoot.pit?.minX === 0 && chunkBoot.pit?.minY === 0
    && chunkBoot.pit?.maxX === 1 && chunkBoot.pit?.maxY === 1
    && chunkBoot.spawn.x === 0.5 && chunkBoot.spawn.y === -2.5,
  'browser boots the half-size 9×9 run room with canonical cells, pit, and spawn');

  const coverageBefore = await page.evaluate(() => {
    const pd = window.__pd;
    const radius = pd.session.chunkLoadRadius;
    pd.setCameraDistance(3);
    return { radius };
  });
  await page.waitForFunction((radius) => window.__pd.session.chunkLoadRadius > radius, coverageBefore.radius);
  const coverageZoom = await page.evaluate(() => {
    const pd = window.__pd;
    const session = pd.session;
    const loadedChunks = new Set([...session.chunkTerrain.manager.chunks.values()]
      .filter((chunk) => chunk.loaded).map((chunk) => chunk.id));
    const loadedCells = [...session.chunkTerrain.cells.values()]
      .filter((cell) => loadedChunks.has(cell.chunkId)).length;
    const visible = pd.getView().terrain ?? [];
    return {
      radius: session.chunkLoadRadius,
      loadedCells,
      visible: visible.length,
      stale: visible.filter((cell) => !loadedChunks.has(cell.chunkId)).length,
    };
  });
  ok(coverageZoom.radius > coverageBefore.radius && coverageZoom.visible === coverageZoom.loadedCells
    && coverageZoom.stale === 0,
  'browser camera zoom loads enough chunks and terrain view never includes unloaded cells');
  await page.evaluate(() => window.__pd.setCameraDistance(0.9));
  await page.waitForFunction((radius) => window.__pd.session.chunkLoadRadius === radius, coverageBefore.radius);

  const terrainBefore = await page.evaluate(() => {
    const session = window.__pd.session;
    const cell = [...session.chunkTerrain.cells.values()].find((candidate) =>
      candidate.rect.minX <= session.player.pos.x && session.player.pos.x <= candidate.rect.maxX
      && candidate.rect.minY <= session.player.pos.y && session.player.pos.y <= candidate.rect.maxY);
    return { id: cell.id, elevation: session.map.segments.get(cell.id).elevation };
  });
  await page.keyboard.press('=');
  await page.waitForTimeout(450);
  const terrainAfter = await page.evaluate((id) => {
    const session = window.__pd.session;
    return {
      elevation: session.map.segments.get(id).elevation,
      viewElevation: window.__pd.getView().terrain?.find((cell) => cell.id === id)?.elevation,
      playerZ: session.player.pos.z,
    };
  }, terrainBefore.id);
  ok(terrainAfter.elevation > terrainBefore.elevation
    && terrainAfter.viewElevation === terrainAfter.elevation
    && Math.abs(terrainAfter.playerZ - terrainAfter.elevation) < 1e-6,
  'raise-cell changes canonical elevation, rendered terrain and grounded actor Z in real time');

  await debugClick(page, 'Test range spawn');
  const beforeDodge = await page.evaluate(() => window.__pd.session.player.pos.x);
  await page.keyboard.down('d');
  await page.waitForFunction((before) => window.__pd.session.player.pos.x > before, beforeDodge, { timeout: 1000 });
  const beforeSpace = await page.evaluate(() => window.__pd.session.player.pos.x);
  await page.keyboard.press('Space');
  await page.waitForFunction((before) => {
    const session = window.__pd.session;
    const dodge = session.player.components.dodge;
    return session.player.pos.x > before && (dodge?.cooldownUntilMs ?? 0) > session.world.timeMs;
  }, beforeSpace, { timeout: 1000 });
  const dodge = await page.evaluate(() => {
    const session = window.__pd.session;
    const player = session.player;
    return {
      x: player.pos.x,
      cooldown: (player.components.dodge?.cooldownUntilMs ?? 0) - session.world.timeMs,
    };
  });
  await page.keyboard.up('d');
  // The active window is short; the persistent cooldown proves that the dodge
  // started even if this evaluation happens after that window has elapsed.
  ok(dodge.x > beforeSpace && dodge.cooldown > 0,
    'Space performs a movement-direction map dodge with cooldown');
  const dodgeRadial = await page.evaluate(() => {
    const item = document.querySelector('#player-cooldowns [data-ability-id="dodge"]');
    const ring = item?.querySelector('.cooldown-ring');
    return {
      found: !!item,
      degrees: ring instanceof HTMLElement ? ring.style.getPropertyValue('--cooldown-deg') : '',
      text: item?.textContent ?? '',
    };
  });
  ok(dodgeRadial.found && dodgeRadial.degrees.length > 0 && dodgeRadial.text.includes('s'),
    'dodge cooldown uses a canonical radial progress indicator');

  await debugClick(page, 'Pause / resume');
  const pausedAt = await page.evaluate(() => window.__pd.session.world.timeMs);
  await page.waitForTimeout(120);
  const pausedAfter = await page.evaluate(() => window.__pd.session.world.timeMs);
  ok(pausedAfter === pausedAt, 'pause stops the simulation clock');
  await debugClick(page, 'Pause / resume');

  await debugClick(page, 'Test chill');
  await page.waitForTimeout(750);
  const chilled = await page.evaluate(() => window.__pd.session.player.components.statuses
    ?.some((status) => status.statusId === 'chilled') ?? false);
  ok(chilled, 'map status zone applies chill through the live session');
  const statusHud = await page.evaluate(() => ({
    icons: [...document.querySelectorAll('#player-status-icons .status-icon')].map((icon) => ({
      id: icon.getAttribute('data-status-id'),
      text: icon.textContent ?? '',
    })),
    aboveHp: document.getElementById('player-status-icons')?.nextElementSibling
      ?.classList.contains('player-hp-row') ?? false,
  }));
  ok(statusHud.aboveHp && statusHud.icons.some((icon) => icon.id === 'chilled' && icon.text.includes('×') && icon.text.includes('s')),
    'player status icons show canonical stacks and remaining duration above the HP bar');

  await debugClick(page, 'Summon Dummy');
  const summoned = await page.evaluate(() => {
    const session = window.__pd.session;
    const actor = session.targets.find((target) => target.defId === 'training_dummy');
    return {
      present: !!actor,
      canonical: !!actor && session.map.actors.get(actor.id) === actor,
    };
  });
  ok(summoned.present && summoned.canonical, 'debug summon shares the canonical map actor');

  const stress = await page.evaluate(() => {
    const pd = window.__pd;
    const normal = pd.session;
    window.__stressNormalSession = normal;
    const started = pd.startStressRoom({ count: 2, fireEveryMs: 0 });
    const session = pd.session;
    return {
      started,
      separate: session !== normal,
      count: session.targets.length,
      fullAI: [...session.aiControllers.values()].every((controller) => controller.aiProfile === 'full'),
      canonical: session.targets.every((actor) => session.map.actors.get(actor.id) === actor),
      debug: !!session.stress,
    };
  });
  ok(stress.started && stress.separate && stress.count === 2 && stress.fullAI && stress.canonical && stress.debug,
    'browser starts an isolated canonical full-AI stress room');
  await page.waitForFunction(() =>
    (window.__pd.session.stress?.shotsFired ?? 0) > 0
    && (window.__pd.session.world.projectiles?.length ?? 0) > 0,
  undefined, { timeout: 5000 });
  const stressShots = await page.evaluate(() => ({
    shots: window.__pd.session.stress?.shotsFired ?? 0,
    projectiles: window.__pd.session.world.projectiles?.length ?? 0,
  }));
  ok(stressShots.shots > 0 && stressShots.projectiles > 0, 'live stress room fires canonical projectiles');
  const stressRestored = await page.evaluate(() => {
    window.__pd.exitStressRoom();
    return {
      same: window.__pd.session === window.__stressNormalSession,
      debug: !!window.__pd.session.stress,
    };
  });
  ok(stressRestored.same && !stressRestored.debug, 'leaving stress restores the exact normal session');

  const quality = await page.evaluate(() => {
    const pd = window.__pd;
    const before = pd.getQualityProfile();
    pd.setQualityProfile('low');
    const low = pd.getQualityProfile();
    pd.setQualityProfile(before);
    return { before, low, restored: pd.getQualityProfile() };
  });
  ok(quality.before === 'normal' && quality.low === 'low' && quality.restored === quality.before,
    'low-end presentation preset toggles without changing the session');

  await debugClick(page, 'Raise temporary wall (TTL)');
  const wall = await page.evaluate(() => (window.__pd.session.world.obstacles ?? [])
    .filter((obstacle) => obstacle.id.startsWith('manual_deform_'))
    .map((obstacle) => obstacle.expiresAtMs));
  ok(wall.length > 0 && wall.every((expiry) => expiry !== undefined), 'debug deformation raises a real TTL wall');
  await debugClick(page, 'Clear deformation');

  const boss = await page.evaluate(() => {
    window.__pd.goToArena('boss');
    const session = window.__pd.session;
    return {
      active: session.activeArenaId,
      kind: session.arenas.get('boss')?.boss.kind,
      pits: window.__pd.getView().zones.filter((zone) => zone.color === 'pit').length,
      playerPresent: session.world.actors.has('player'),
      playerPanel: !!window.__pd.getView().playerPanel,
      minimap: !!window.__pd.getView().minimap,
    };
  });
  ok(boss.active === 'boss' && boss.kind === 'boss' && boss.playerPresent
    && boss.playerPanel && boss.minimap,
  'boss arena remains live through the direct arena transition with the player HUD');
  ok(boss.pits === 0, 'boss arena has no legacy visual pits');
  await page.evaluate(() => window.__pd.leaveArena());
  const returned = await page.evaluate(() => ({
    active: window.__pd.session.activeArenaId ?? null,
    player: window.__pd.session.world.actors.has('player'),
    canonical: window.__pd.session.map.actors.get('player') === window.__pd.session.player,
  }));
  ok(returned.active === null && returned.player && returned.canonical,
    'leaving the arena restores the canonical main-map player');

  const elite = await page.evaluate(() => {
    window.__pd.goToArena('elite');
    const session = window.__pd.session;
    const field = session.arenas.get('elite');
    return {
      active: session.activeArenaId,
      kind: field?.boss.kind,
      phase: field?.boss.phase ?? null,
      phaseLess: field?.ctl.phaseLess,
      pits: window.__pd.getView().zones.filter((zone) => zone.color === 'pit').length,
      playerPanel: !!window.__pd.getView().playerPanel,
      minimap: !!window.__pd.getView().minimap,
    };
  });
  ok(elite.active === 'elite' && elite.kind === 'elite' && elite.phase === null && elite.phaseLess
    && elite.playerPanel && elite.minimap,
  'elite arena retains phase-less boss/elite gameplay and player HUD');
  ok(elite.pits === 0, 'elite arena has no legacy visual pits');
  await page.evaluate(() => window.__pd.leaveArena());

  const saveLoad = await page.evaluate(() => {
    const pd = window.__pd;
    pd.session.player.hp = 73;
    pd.save();
    pd.restart();
    pd.load();
    return {
      hp: pd.session.player.hp,
      panelHp: pd.getView().playerPanel?.hp,
      minimap: !!pd.getView().minimap,
      version: JSON.parse(localStorage.getItem('polydungeon.session.v2')).version,
    };
  });
  ok(saveLoad.hp === 73 && saveLoad.panelHp === 73 && saveLoad.minimap && saveLoad.version === 2,
    'v2 localStorage save/load restores player state and player HUD');

  const arenaSaveLoad = await page.evaluate(() => {
    const pd = window.__pd;
    pd.goToArena('boss');
    const field = pd.session.arenas.get('boss');
    field.boss.hp = 777;
    field.ctl.forceNextPattern = 'slam';
    pd.save();
    pd.restart();
    pd.load();
    const restored = pd.session;
    const restoredField = restored.arenas.get('boss');
    return {
      active: restored.activeArenaId,
      hp: restoredField?.boss.hp,
      forced: restoredField?.ctl.forceNextPattern,
      canonicalPlayer: restored.world.actors.get('player') === restored.player,
      pits: pd.getView().zones.filter((zone) => zone.color === 'pit').length,
      playerPanel: !!pd.getView().playerPanel,
      minimap: !!pd.getView().minimap,
    };
  });
  ok(arenaSaveLoad.active === 'boss' && arenaSaveLoad.hp === 777 && arenaSaveLoad.forced === 'slam'
    && arenaSaveLoad.canonicalPlayer && arenaSaveLoad.pits === 0
    && arenaSaveLoad.playerPanel && arenaSaveLoad.minimap,
  'v2 save/load restores an active arena, boss controller state, canonical player and player HUD');
  await page.evaluate(() => window.__pd.leaveArena());

  await page.evaluate(() => window.__pd.start({
    classId: 'mage', mode: 'test', seed: 42,
  }));
  await openDebug(page);
  await debugClick(page, 'Summon Dummy');
  await page.evaluate(() => {
    const session = window.__pd.session;
    const dummy = session.targets.find((target) => target.defId === 'training_dummy');
    if (!dummy) return;
    session.aiControllers.delete(dummy.id);
    dummy.components.ai = undefined;
    dummy.pos = { x: 5, y: 5, z: 0 };
    dummy.speed = 0;
    dummy.hp = 100_000;
    dummy.maxHp = 100_000;
    session.player.pos = { x: -5, y: 5, z: 0 };
    session.player.hp = 100_000;
    session.player.maxHp = 100_000;
    session.attackCooldownMs = 0;
  });
  await page.waitForFunction(() => window.__pd.session.world.projectiles
    ?.some((projectile) => projectile.abilityId === 'mag_basic_arcane_bolt'), undefined, { timeout: 5000 });
  const projectileSaveLoad = await page.evaluate(() => {
    const pd = window.__pd;
    pd.save();
    pd.restart();
    pd.load();
    const session = pd.session;
    return {
      version: JSON.parse(localStorage.getItem('polydungeon.session.v2')).version,
      projectiles: session.world.projectiles?.map((projectile) => projectile.abilityId) ?? [],
      dummyHp: session.targets.find((target) => target.defId === 'training_dummy')?.hp,
    };
  });
  ok(projectileSaveLoad.version === 2 && projectileSaveLoad.projectiles.includes('mag_basic_arcane_bolt')
    && projectileSaveLoad.dummyHp === 100_000,
  'v2 save/load preserves an in-flight automatic projectile');
  await page.waitForFunction(() => {
    const dummy = window.__pd.session.targets.find((target) => target.defId === 'training_dummy');
    return dummy && dummy.hp < 100_000;
  }, undefined, { timeout: 5000 });
  ok(true, 'restored automatic projectile continues to damage its target');

  await page.evaluate(() => {
    const pd = window.__pd;
    pd.start({ classId: 'mage', subclassId: 'mag_elements', mode: 'test', seed: 2 });
    const session = pd.session;
    const progression = session.player.components.heroProgression;
    progression.level = 2;
    progression.kitStartLevel = 1;
    progression.xp = 1;
    progression.abilityLevels = {
      mag_elements_rotation: 1,
      mag_elements_bolt: 1,
    };
    session.player.components.heroAbilities.proc = { elementRotationIndex: 0 };
    session.player.components.abilities = { cooldowns: {} };
    session.player.pos = { x: 0, y: 0, z: 0 };
    session.player.hp = session.player.maxHp = 100_000;
    session.world.obstacles = [];
    session.world.projectiles = [];
    const enemies = [...session.world.actors.values()].filter((actor) => actor.team === 'enemy');
    enemies.forEach((enemy, index) => {
      enemy.pos = { x: 8 + index * 0.35, y: 0, z: 0 };
      enemy.hp = enemy.maxHp = 100_000;
      enemy.speed = 0;
      if (enemy.components.ai) enemy.components.ai = undefined;
      if (enemy.components.enemyAI) enemy.components.enemyAI = undefined;
    });
  });
  const mageShots = [];
  for (const [index, element] of ['fire', 'ice', 'lightning', 'void'].entries()) {
    await page.waitForFunction((wanted) => {
      const session = window.__pd.session;
      return session.world.projectiles?.some((projectile) =>
        projectile.abilityId === 'mag_elements_bolt' && projectile.element === wanted);
    }, element, { timeout: 5000 });
    mageShots.push(await page.evaluate(() => {
      const session = window.__pd.session;
      const projectile = [...(session.world.projectiles ?? [])]
        .filter((candidate) => candidate.abilityId === 'mag_elements_bolt').at(-1);
      return {
        element: projectile?.element,
        statuses: projectile?.appliesStatusIds ?? [],
        rotation: session.player.components.heroAbilities?.proc?.elementRotationIndex,
      };
    }));
    if (index < 3) {
      await page.evaluate(() => {
        const session = window.__pd.session;
        session.world.projectiles = [];
        session.player.components.abilities.cooldowns.mag_elements_bolt = 0;
      });
    }
  }
  ok(mageShots.map((shot) => shot.element).join(',') === 'fire,ice,lightning,void'
    && mageShots.every((shot, index) => shot.rotation === (index + 1) % 4)
    && JSON.stringify(mageShots.map((shot) => shot.statuses)) === JSON.stringify([
      ['burning'], ['chilled'], ['mag_elements_lightning'], ['cursed'],
    ]),
  'Mage browser casts fire → ice → lightning → void through automatic bolt');

  await page.evaluate(() => {
    const session = window.__pd.session;
    session.world.projectiles = [];
    session.player.components.abilities.cooldowns.mag_elements_bolt = 0;
  });
  await page.waitForFunction(() => {
    const session = window.__pd.session;
    return session.player.components.heroAbilities?.proc?.elementRotationIndex === 1
      && session.world.projectiles?.some((projectile) =>
        projectile.abilityId === 'mag_elements_bolt' && projectile.element === 'fire');
  }, undefined, { timeout: 5000 });
  const mageSaveLoad = await page.evaluate(() => {
    const pd = window.__pd;
    const before = pd.session.player.components.heroAbilities?.proc?.elementRotationIndex;
    pd.save();
    pd.restart();
    pd.load();
    const session = pd.session;
    return {
      before,
      after: session.player.components.heroAbilities?.proc?.elementRotationIndex,
      subclass: session.player.components.heroAbilities?.subclassId,
      boltLevel: session.player.components.heroProgression?.abilityLevels.mag_elements_bolt,
      projectiles: session.world.projectiles
        ?.filter((projectile) => projectile.abilityId === 'mag_elements_bolt')
        .map((projectile) => projectile.element) ?? [],
    };
  });
  ok(mageSaveLoad.before === 1 && mageSaveLoad.after === 1
    && mageSaveLoad.subclass === 'mag_elements' && mageSaveLoad.boltLevel === 1
    && mageSaveLoad.projectiles.includes('fire'),
  'Mage rotation and in-flight bolt survive v2 save/load');

  const legacyReset = await page.evaluate(() => {
    localStorage.removeItem('polydungeon.session.v2');
    localStorage.setItem('polydungeon.session.v1', JSON.stringify({ version: 1, scenes: {} }));
    window.__pd.load();
    return {
      legacy: localStorage.getItem('polydungeon.session.v1'),
      notice: document.getElementById('err')?.textContent ?? '',
      active: window.__pd.session.activeArenaId ?? null,
    };
  });
  ok(legacyReset.legacy === null && legacyReset.active === null && legacyReset.notice.includes('версии 1'),
    'v1 scene save is explicitly reset with a visible notice');
  await page.evaluate(() => window.__pd.start({
    classId: 'warrior', mode: 'test', seed: 42,
  }));

  const runBoot = await page.evaluate(() => {
    const session = window.__pd.session;
    return {
      preset: session.run?.currentPresetId,
      doors: session.run?.doors.length ?? 0,
      targets: session.targets.length,
      stationary: session.targets.every((actor) => actor.speed === 0 && !actor.components.ai),
    };
  });
  ok(runBoot.preset === 'tutorial' && runBoot.doors === 4 && runBoot.targets >= 1 && runBoot.targets <= 3 && runBoot.stationary,
    'browser boots the seeded tutorial with stationary dummies and four doors');

  const runTransition = await page.evaluate(() => {
    const pd = window.__pd;
    const session = pd.session;
    const player = session.player;
    const oldRoom = session.run.currentRoomId;
    const oldWorld = session.world;
    const oldLabels = pd.getView().labels?.map((label) => label.text) ?? [];
    window.__runOldWorld = oldWorld;
    window.__runPlayer = player;
    const blocked = pd.chooseDoor('right');
    const blockedRoom = pd.session.run.currentRoomId;
    for (const actor of [...session.world.actors.values()]) {
      if (actor.team === 'enemy' && actor.alive && actor.hp > 0) {
        session.pipe.resolveEvent(session.world, {
          kind: 'damage', sourceId: 'browser-test', targetId: actor.id,
          damageType: 'pure', amount: actor.hp + 1,
        });
      }
    }
    const chosen = pd.chooseDoor('right');
    const next = pd.session;
    const nextView = pd.getView();
    return {
      chosen,
      blocked,
      blockedRoom,
      oldRoom,
      newRoom: next.run.currentRoomId,
      path: next.run.path,
      directions: next.run.doorDirections,
      locks: next.run.lockedDoors[oldRoom],
      oldActors: oldWorld.actors.size,
      samePlayer: next.player === player,
      canonicalPlayer: next.map.actors.get(next.player.id) === next.player,
      inheritedLabels: nextView.labels?.filter((label) => oldLabels.includes(label.text)).length ?? 0,
      pits: nextView.zones.filter((zone) => zone.color === 'pit').length,
      walls: nextView.walls.length,
      contentZones: next.content.zones.length,
      contentObstacles: next.content.obstacles.length,
    };
  });
  ok(runTransition.blocked === false && runTransition.blockedRoom === runTransition.oldRoom,
    'browser door choice is blocked while enemies remain');
  ok(runTransition.chosen && runTransition.newRoom !== runTransition.oldRoom
    && runTransition.path.length === 2 && runTransition.directions[0] === 'right'
    && runTransition.locks.length === 4 && runTransition.oldActors === 0
    && runTransition.samePlayer && runTransition.canonicalPlayer,
  'browser door choice creates a unique room and unloads the previous room');
  ok(runTransition.inheritedLabels === 0 && runTransition.pits === 0 && runTransition.walls === 0
    && runTransition.contentZones === 0 && runTransition.contentObstacles === 0,
  'browser door choice removes inherited map labels, pits, walls and content');

  const runSaveLoad = await page.evaluate(() => {
    const pd = window.__pd;
    const before = pd.session;
    const expected = JSON.parse(JSON.stringify(before.run));
    before.player.hp = 88;
    pd.save();
    pd.restart();
    pd.load();
    const restored = pd.session;
    const after = JSON.parse(JSON.stringify(restored.run));
    const pathLength = restored.run.path.length;
    const routeLength = restored.run.doorDirections.length;
    const loadedRoom = restored.run.currentRoomId;
    const blocked = pd.chooseDoor('left');
    const blockedRoom = restored.run.currentRoomId;
    for (const actor of [...restored.world.actors.values()]) {
      if (actor.team === 'enemy' && actor.alive && actor.hp > 0) {
        restored.pipe.resolveEvent(restored.world, {
          kind: 'damage', sourceId: 'browser-test', targetId: actor.id,
          damageType: 'pure', amount: actor.hp + 1,
        });
      }
    }
    const next = pd.chooseDoor('left');
    return {
      hp: restored.player.hp,
      sameRun: JSON.stringify(after) === JSON.stringify(expected),
      pathLength,
      loadedRoom,
      blocked,
      blockedRoom,
      next,
      unique: new Set(restored.run.visitedIds).size === restored.run.visitedIds.length,
      routeLength,
    };
  });
  ok(runSaveLoad.hp === 88 && runSaveLoad.sameRun && runSaveLoad.next && runSaveLoad.unique
    && runSaveLoad.pathLength === 2 && runSaveLoad.routeLength === 1
    && runSaveLoad.blocked === false && runSaveLoad.blockedRoom === runSaveLoad.loadedRoom,
  'v2 save/load restores seeded room path, doors, locks and RNG state');

  await page.evaluate(() => window.__pd.start({ classId: 'warrior', mode: 'release', seed: 42 }));
  await page.evaluate(() => {
    const session = window.__pd.session;
    for (const actor of [...session.world.actors.values()]) {
      if (actor.team === 'enemy' && actor.alive && actor.hp > 0) {
        session.pipe.resolveEvent(session.world, {
          kind: 'damage', sourceId: 'browser-reward-test', targetId: actor.id,
          damageType: 'pure', amount: actor.hp + 1,
        });
      }
    }
  });
  await page.waitForFunction(() => document.getElementById('room-reward')?.hidden === false);
  const rewardUi = await page.evaluate(() => {
    const pd = window.__pd;
    const reward = pd.session.run?.roomReward;
    return {
      status: reward?.status,
      count: document.querySelectorAll('#room-reward .room-reward-offer').length,
      ids: [...document.querySelectorAll('#room-reward .room-reward-offer')].map((button) => button.dataset.offerId),
      savedIds: reward?.offers.map((offer) => offer.catalogId) ?? [],
      blocked: pd.chooseDoor('right'),
      room: pd.session.run?.currentRoomId,
      minimapDoorsLocked: pd.getView().minimap?.doors.every((door) => door.locked) ?? false,
    };
  });
  ok(rewardUi.status === 'pending' && rewardUi.count === 2
    && rewardUi.ids.length === 2 && rewardUi.ids.every((id, index) => id === rewardUi.savedIds[index])
    && rewardUi.blocked === false && rewardUi.room && rewardUi.minimapDoorsLocked,
  'room-clear HUD shows two approved seeded reward choices and blocks the door until acquisition');

  const pendingRewardRestore = await page.evaluate(() => {
    const pd = window.__pd;
    const expected = JSON.stringify(pd.session.run?.roomReward);
    pd.save();
    pd.restart();
    pd.load();
    return {
      same: JSON.stringify(pd.session.run?.roomReward) === expected,
      status: pd.session.run?.roomReward?.status,
      count: pd.session.run?.roomReward?.offers.length ?? 0,
    };
  });
  await page.waitForFunction(() => document.getElementById('room-reward')?.hidden === false);
  ok(pendingRewardRestore.same && pendingRewardRestore.status === 'pending' && pendingRewardRestore.count === 2,
    'v2 save/load restores the pending room offers without rerolling them');

  await page.evaluate(() => {
    const session = window.__pd.session;
    const enemy = [...session.world.actors.values()].find((actor) => actor.team === 'enemy');
    if (enemy) {
      enemy.alive = true;
      enemy.hp = 1;
    }
  });
  await page.waitForFunction(() => {
    const button = document.querySelector('#room-reward .room-reward-offer');
    return button?.disabled === true
      && document.getElementById('room-reward-title')?.textContent?.includes('повторной');
  });
  const reinforcedReward = await page.evaluate(() => {
    const pd = window.__pd;
    const offer = pd.session.run?.roomReward?.offers[0];
    const claimed = offer ? pd.chooseReward(offer.catalogId) : true;
    const button = offer
      ? document.querySelector(`#room-reward [data-offer-id="${offer.catalogId}"]`)
      : null;
    return {
      claimed,
      status: pd.session.run?.roomReward?.status,
      owned: offer ? pd.session.player.components.skillset?.skills[offer.skillId]?.level : undefined,
      hidden: document.getElementById('room-reward')?.hidden,
      disabled: button?.disabled === true,
    };
  });
  await page.evaluate(() => {
    const session = window.__pd.session;
    const enemy = [...session.world.actors.values()].find((actor) => actor.team === 'enemy');
    if (enemy) {
      enemy.alive = false;
      enemy.hp = 0;
    }
  });
  await page.waitForFunction(() => document.querySelector('#room-reward .room-reward-offer')?.disabled === false);
  ok(reinforcedReward.claimed === false && reinforcedReward.status === 'pending'
    && reinforcedReward.owned === undefined && reinforcedReward.hidden === false && reinforcedReward.disabled,
  'room-clear reward stays pending and disabled while reinforcements are alive');

  const rewardClaim = await page.evaluate(() => {
    const pd = window.__pd;
    const reward = pd.session.run?.roomReward;
    const offer = reward?.offers[0];
    const button = offer
      ? document.querySelector(`#room-reward [data-offer-id="${offer.catalogId}"]`)
      : null;
    button?.click();
    return {
      id: offer?.catalogId,
      skillId: offer?.skillId,
      level: offer?.level,
      status: pd.session.run?.roomReward?.status,
      ownedLevel: offer ? pd.session.player.components.skillset?.skills[offer.skillId]?.level : undefined,
      hidden: document.getElementById('room-reward')?.hidden,
    };
  });
  await page.waitForFunction(() => document.getElementById('room-reward')?.hidden === true);
  const rewardDoor = await page.evaluate(() => window.__pd.chooseDoor('right'));
  ok(rewardClaim.id && rewardClaim.status === 'claimed' && rewardClaim.ownedLevel === rewardClaim.level
    && rewardClaim.hidden === true && rewardDoor === true,
  'clicking one reward acquires exactly its offered level, hides the choice and opens the door');

  const deathSetup = await page.evaluate(() => {
    const pd = window.__pd;
    pd.start({ classId: 'warrior', mode: 'release', seed: 42 });
    const session = pd.session;
    const source = [...session.world.actors.values()].find((actor) => actor.team === 'enemy' && actor.alive);
    session.player.hp = 1;
    session.pipe.resolveEvent(session.world, {
      kind: 'damage', sourceId: source?.id ?? 'browser-death', targetId: 'player',
      damageType: 'physical', amount: 9999, abilityId: 'slash',
    });
    return {
      dead: session.flags.playerDead === true,
      sourceId: source?.id ?? null,
      log: session.run?.deathLog ?? null,
      time: session.world.timeMs,
    };
  });
  await page.waitForFunction(() => document.getElementById('death-menu')?.hidden === false);
  const deathDialog = await page.evaluate(() => ({
    mainVisible: document.getElementById('death-main-view')?.hidden === false,
    logHidden: document.getElementById('death-log-view')?.hidden === true,
    choicesHidden: document.getElementById('death-restart-choices')?.hidden === true,
    time: window.__pd.session.world.timeMs,
  }));
  await page.waitForTimeout(250);
  const deathTimeAfter = await page.evaluate(() => window.__pd.session.world.timeMs);
  ok(deathSetup.dead && deathSetup.log?.cause === 'damage' && deathSetup.log?.sourceId === deathSetup.sourceId
    && deathSetup.log?.level === 1 && typeof deathSetup.log?.xp === 'number'
    && deathDialog.mainVisible && deathDialog.logHidden && deathDialog.choicesHidden
    && deathTimeAfter === deathDialog.time,
  'lethal damage opens the death menu with attribution and freezes the simulation');

  const deathReload = await page.evaluate(() => {
    const pd = window.__pd;
    pd.save();
    const saved = localStorage.getItem('polydungeon.session.v2') !== null;
    pd.restart();
    pd.load();
    return { saved, dead: pd.session.flags.playerDead === true, cause: pd.session.run?.deathLog?.cause ?? null };
  });
  await page.waitForFunction(() => document.getElementById('death-menu')?.hidden === false);
  ok(deathReload.saved && deathReload.dead && deathReload.cause === 'damage',
    'v2 save/load restores the death log and reopens the death menu');

  await page.evaluate(() => document.getElementById('death-view-log')?.click());
  const deathLogView = await page.evaluate(() => {
    const fields = {};
    for (const el of document.querySelectorAll('#death-log-content [data-death-field]')) {
      fields[el.dataset.deathField] = el.dataset.deathValue;
    }
    return {
      visible: document.getElementById('death-log-view')?.hidden === false,
      mainHidden: document.getElementById('death-main-view')?.hidden === true,
      fields,
    };
  });
  ok(deathLogView.visible && deathLogView.mainHidden
    && ['level', 'xp', 'location', 'time', 'cause', 'source'].every((key) => deathLogView.fields[key] !== undefined)
    && deathLogView.fields.cause === 'damage',
  'death log lists level/XP, location, time, cause and the damage source');

  const sameHero = await page.evaluate(() => {
    document.getElementById('death-log-back')?.click();
    document.getElementById('death-restart')?.click();
    const choicesVisible = document.getElementById('death-restart-choices')?.hidden === false;
    const before = window.__pd.session;
    document.getElementById('death-same-hero')?.click();
    const session = window.__pd.session;
    return {
      choicesVisible,
      newSession: session !== before,
      alive: session.player.alive === true && session.flags.playerDead !== true,
      heroClass: session.player.components.heroAbilities?.heroClass ?? null,
      hidden: document.getElementById('death-menu')?.hidden === true,
    };
  });
  ok(sameHero.choicesVisible && sameHero.newSession && sameHero.alive && sameHero.heroClass === 'warrior' && sameHero.hidden,
    'Restart → Same hero starts a fresh run with the same class and closes the dialog');

  await page.evaluate(() => {
    const session = window.__pd.session;
    session.player.hp = 0;
    session.player.alive = false;
  });
  await page.waitForFunction(() => document.getElementById('death-menu')?.hidden === false);
  const differentHero = await page.evaluate(() => {
    document.getElementById('death-restart')?.click();
    document.getElementById('death-different-hero')?.click();
    return {
      menuOpen: document.getElementById('main-menu')?.hidden === false,
      deathOpen: document.getElementById('death-menu')?.hidden === false,
    };
  });
  const differentStarted = await page.evaluate(() => {
    const started = window.__pd.start({ classId: 'mage', mode: 'release', seed: 7 });
    return {
      started,
      heroClass: window.__pd.session.player.components.heroAbilities?.heroClass ?? null,
      deathHidden: document.getElementById('death-menu')?.hidden === true,
      menuHidden: document.getElementById('main-menu')?.hidden === true,
    };
  });
  ok(differentHero.menuOpen && differentHero.deathOpen && differentStarted.started === true
    && differentStarted.heroClass === 'mage' && differentStarted.deathHidden && differentStarted.menuHidden,
  'Restart → Different hero opens the hero picker and a new class run closes both overlays');

  await page.evaluate(() => {
    const session = window.__pd.session;
    session.player.hp = 0;
    session.player.alive = false;
  });
  await page.waitForFunction(() => document.getElementById('death-menu')?.hidden === false);
  const exitState = await page.evaluate(() => {
    document.getElementById('death-exit')?.click();
    return {
      menuOpen: document.getElementById('main-menu')?.hidden === false,
      deathHidden: document.getElementById('death-menu')?.hidden === true,
      time: window.__pd.session.world.timeMs,
    };
  });
  await page.waitForTimeout(250);
  const exitTimeAfter = await page.evaluate(() => window.__pd.session.world.timeMs);
  ok(exitState.menuOpen && exitState.deathHidden && exitTimeAfter === exitState.time,
    'Exit to menu closes the death dialog and leaves the run paused in the main menu');

  const deleteSetup = await page.evaluate(() => {
    localStorage.setItem('polydungeon.hero-profile.v1', JSON.stringify({
      version: 1, achievements: ['browser-achievement'], unlockedSubclassIds: ['war_guard'],
    }));
    window.__pd.openMenu();
    return { saved: localStorage.getItem('polydungeon.session.v2') !== null };
  });
  const firstDelete = await page.evaluate(() => {
    const button = document.getElementById('menu-delete');
    button?.click();
    return {
      saved: localStorage.getItem('polydungeon.session.v2') !== null,
      armed: button?.textContent ?? '',
      message: document.getElementById('menu-message')?.textContent ?? '',
    };
  });
  const secondDelete = await page.evaluate(() => {
    document.getElementById('menu-delete')?.click();
    return {
      saved: localStorage.getItem('polydungeon.session.v2') !== null,
      legacy: localStorage.getItem('polydungeon.session.v1') !== null,
      profile: JSON.parse(localStorage.getItem('polydungeon.hero-profile.v1') ?? '{}'),
      message: document.getElementById('menu-message')?.textContent ?? '',
    };
  });
  ok(deleteSetup.saved && firstDelete.saved && firstDelete.armed.includes('Подтвердите')
    && firstDelete.message.includes('Дисклеймер') && !secondDelete.saved && !secondDelete.legacy
    && secondDelete.profile.achievements?.includes('browser-achievement')
    && secondDelete.profile.unlockedSubclassIds?.includes('war_guard'),
  'delete requires two confirmations and preserves achievements and unlocked subclasses');

  await page.evaluate(() => window.__pd.start({ classId: 'warrior', mode: 'test', seed: 42 }));
  await openDebug(page);
  await debugClick(page, 'Summon Dummy');
  const warriorSetup = await page.evaluate(() => {
    const session = window.__pd.session;
    const dummy = session.targets.find((target) => target.defId === 'training_dummy');
    if (!dummy) return { found: false };
    for (const target of session.targets) {
      if (target !== dummy) target.pos = { x: 40, y: 40, z: 0 };
    }
    session.aiControllers.delete(dummy.id);
    dummy.components.ai = undefined;
    dummy.pos = { x: 1.5, y: 0, z: 0 };
    dummy.speed = 0;
    dummy.hp = 100_000;
    dummy.maxHp = 100_000;
    session.player.pos = { x: 0, y: 0, z: 0 };
    session.player.hp = 100_000;
    session.player.maxHp = 100_000;
    session.attackCooldownMs = 0;
    if (session.player.components.abilities) session.player.components.abilities.cooldowns = {};
    return { found: true };
  });
  await page.waitForFunction(() => {
    const session = window.__pd.session;
    const dummy = session.targets.find((target) => target.defId === 'training_dummy');
    const cooldown = session.player.components.abilities?.cooldowns?.war_basic_cleave ?? 0;
    return !!dummy && dummy.hp < 100_000
      && (session.world.knockbacks ?? []).some((knockback) => knockback.targetId === dummy.id)
      && cooldown > session.world.timeMs;
  }, undefined, { timeout: 5000 });
  const warriorAttack = await page.evaluate(() => {
    const session = window.__pd.session;
    const dummy = session.targets.find((target) => target.defId === 'training_dummy');
    return {
      classId: session.player.components.heroAbilities?.heroClass ?? null,
      abilityId: session.player.components.heroAbilities?.lastActivation?.abilityId ?? null,
      damaged: !!dummy && dummy.hp < 100_000,
      knockedBack: !!dummy && (session.world.knockbacks ?? []).some((knockback) => knockback.targetId === dummy.id),
      cooldownActive: (session.player.components.abilities?.cooldowns?.war_basic_cleave ?? 0) > session.world.timeMs,
    };
  });
  ok(warriorSetup.found && warriorAttack.classId === 'warrior' && warriorAttack.abilityId === 'war_basic_cleave'
    && warriorAttack.damaged && warriorAttack.knockedBack && warriorAttack.cooldownActive,
  'Warrior browser cleave damages and knocks back through automatic cooldown');

  for (const [classId, abilityId, targetX] of [
    ['warrior', 'war_basic_cleave', 1.5],
    ['rogue', 'rog_basic_dual_slash', 1.5],
    ['mage', 'mag_basic_arcane_bolt', 5],
    ['demonologist', 'dem_basic_demon_claw', 1.5],
  ]) {
    await page.evaluate((id) => window.__pd.start({ classId: id, mode: 'test', seed: 42 }), classId);
    await openDebug(page);
    await debugClick(page, 'Summon Dummy');
    const setup = await page.evaluate((x) => {
      const session = window.__pd.session;
      const dummy = session.targets.find((target) => target.defId === 'training_dummy');
      if (!dummy) return { found: false };
      for (const target of session.targets) {
        if (target !== dummy) target.pos = { x: 40, y: 40, z: 0 };
      }
      session.aiControllers.delete(dummy.id);
      dummy.components.ai = undefined;
      dummy.pos = { x, y: 0, z: 0 };
      dummy.speed = 0;
      dummy.hp = 100_000;
      dummy.maxHp = 100_000;
      session.player.pos = { x: 0, y: 0, z: 0 };
      session.player.hp = 100_000;
      session.player.maxHp = 100_000;
      session.player.components.abilities = { cooldowns: {} };
      session.attackCooldownMs = 0;
      return { found: true };
    }, targetX);
    await page.waitForFunction((wantedAbility) => {
      const session = window.__pd.session;
      const dummy = session.targets.find((target) => target.defId === 'training_dummy');
      const cooldown = session.player.components.abilities?.cooldowns?.[wantedAbility] ?? 0;
      return !!dummy && dummy.hp < 100_000
        && session.player.components.heroAbilities?.lastActivation?.abilityId === wantedAbility
        && cooldown > session.world.timeMs;
    }, abilityId, { timeout: 5000 });
    const attack = await page.evaluate((wantedAbility) => {
      const session = window.__pd.session;
      const dummy = session.targets.find((target) => target.defId === 'training_dummy');
      return {
        classId: session.player.components.heroAbilities?.heroClass ?? null,
        abilityId: session.player.components.heroAbilities?.lastActivation?.abilityId ?? null,
        damaged: !!dummy && dummy.hp < 100_000,
        cooldownActive: (session.player.components.abilities?.cooldowns?.[wantedAbility] ?? 0) > session.world.timeMs,
      };
    }, abilityId);
    ok(setup.found && attack.classId === classId && attack.abilityId === abilityId
      && attack.damaged && attack.cooldownActive,
    `${classId} browser basic attack uses its class ability and cooldown`);
  }
  ok(errors.length === 0, `no page/console errors after run transitions${errors.length ? ` (${errors.join(' | ')})` : ''}`);

  await browser.close();
} finally {
  server.kill();
}

if (failures.length) {
  console.error(`\n${failures.length} browser smoke check(s) failed`);
  process.exit(1);
}
console.log('\nall browser smoke checks passed');
