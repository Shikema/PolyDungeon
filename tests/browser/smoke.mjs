// tests/browser/smoke.mjs
// Browser smoke for the replacement multi-scene map: boot/render, portals, zones,
// debug pause, touch input and the far-camera rendering regression.
// Run: npm run test:browser (requires: npx playwright install chromium).

import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4179;
const failures = [];
const ok = (cond, label) => {
  if (!cond) failures.push(label);
  console.log(`${cond ? 'ok  ' : 'FAIL'} - ${label}`);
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
  await page.waitForTimeout(150);
}

async function debugClick(page, text) {
  await page.evaluate((wanted) => {
    const button = [...document.querySelectorAll('#debug-menu button')].find((item) => item.textContent.includes(wanted));
    button?.click();
  }, text);
  await page.waitForTimeout(200);
}

async function closeDebug(page) {
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('#debug-menu button')].find((item) => item.textContent.includes('close'));
    button?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  await page.waitForTimeout(120);
}

async function currentScene(page) {
  return page.evaluate(() => window.__pd?.session.currentSceneId ?? 'missing');
}

async function playerHp(page) {
  return page.evaluate(() => window.__pd?.session.player.hp ?? -1);
}

try {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 420, height: 860 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForTimeout(1000);

  const boot = await page.evaluate(() => ({
    hud: document.querySelector('.hud')?.textContent ?? '',
    canvasW: document.getElementById('game')?.width ?? 0,
    canvasH: document.getElementById('game')?.height ?? 0,
    errBanner: document.getElementById('err')?.textContent ?? '',
    playerHp: document.querySelector('[data-hud-key="Player HP"]')?.textContent ?? '',
    chunksDisplay: getComputedStyle(document.querySelector('[data-hud-key="Chunks"]')).display,
    zoneDisplay: getComputedStyle(document.querySelector('[data-hud-key="Zone"]')).display,
  }));
  ok(errors.length === 0, `no page/console errors${errors.length ? ` (${errors.join(' | ')})` : ''}`);
  ok(boot.hud.includes('POLYDUNGEON') && boot.hud.includes('Hub'), 'HUD shows the new hub map');
  ok(boot.hud.includes('Chunks:'), 'HUD exposes loaded chunk state');
  ok(boot.canvasW > 0 && boot.canvasH > 0, 'canvas has non-zero size');
  ok(!boot.errBanner.includes('Ошибка запуска'), 'no startup error banner');
  ok(boot.playerHp.includes('100 / 100'), 'HUD shows textual current/max player HP');
  ok(boot.chunksDisplay === 'none' && boot.zoneDisplay === 'none', 'phone HUD hides technical chunk/zone rows');

  const camera = await page.evaluate(() => {
    const input = document.querySelector('input[data-debug-camera-distance]');
    if (!(input instanceof HTMLInputElement) || !window.__pd) return { found: false };
    const before = window.__pd.getCameraDistance();
    const set = (value) => {
      input.value = String(value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return window.__pd.getCameraDistance();
    };
    const far = set(2.5);
    const near = set(0.35);
    set(before);
    return { found: true, before, far, near, restored: window.__pd.getCameraDistance() };
  });
  ok(camera.found && camera.before === 0.9, 'camera defaults to a slightly closer distance');
  ok(camera.found && camera.far === 2.5 && camera.near === 0.35 && camera.restored === camera.before, 'camera slider changes distance and restores it');

  // Landscape near zoom must follow the hero rather than crop the scene centre.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(150);
  await page.evaluate(() => window.__pd?.setCameraDistance(0.35));
  await page.waitForTimeout(150);
  const nearCamera = await page.evaluate(() => ({
    position: window.__pd?.getCameraPosition(),
    player: window.__pd ? { ...window.__pd.session.player.pos } : null,
  }));
  ok(
    nearCamera.position && nearCamera.player
      && Math.abs(nearCamera.position.x - nearCamera.player.x) < 0.001
      && nearCamera.position.z > nearCamera.player.y,
    'close camera follows the player in landscape',
  );
  await page.evaluate(() => window.__pd?.setCameraDistance(0.9));
  await page.setViewportSize({ width: 420, height: 860 });
  await page.waitForTimeout(150);

  // Diagnostics are transient and transparent to the game's pointer input.
  const notice = await page.evaluate(() => {
    window.__pd.save();
    const el = document.getElementById('err');
    const rect = el?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : 0;
    const y = rect ? rect.top + rect.height / 2 : 0;
    const hit = rect ? document.elementFromPoint(x, y) : null;
    return {
      pointerEvents: el ? getComputedStyle(el).pointerEvents : 'missing',
      hit: hit?.id ?? hit?.tagName ?? 'none',
      x,
      y,
    };
  });
  ok(notice.pointerEvents === 'none' && notice.hit === 'game', 'notice does not intercept canvas pointer hit-testing');
  if (notice.x > 0 && notice.y > 0) await page.touchscreen.tap(notice.x, notice.y);
  const noticeAfterTap = await page.evaluate(() => {
    const el = document.getElementById('err');
    return el ? { display: getComputedStyle(el).display, text: el.textContent } : { display: 'missing', text: '' };
  });
  ok(noticeAfterTap.display !== 'none' && noticeAfterTap.text.includes('Сессия сохранена'), 'touch tap passes through the visible notice');
  await page.waitForTimeout(5200);
  const noticeExpired = await page.evaluate(() => {
    const el = document.getElementById('err');
    return el ? { display: getComputedStyle(el).display, text: el.textContent } : { display: 'missing', text: '' };
  });
  ok(noticeExpired.display === 'none' && noticeExpired.text === '', 'notice expires and disappears without user dismissal');

  const ui = await page.evaluate(() => {
    const dodge = [...document.querySelectorAll('button')].find((item) => item.textContent === 'DODGE');
    const rect = dodge?.getBoundingClientRect();
    return {
      hasAttackButton: [...document.querySelectorAll('div')].some((item) => item.textContent === '⚔'),
      hasDodgeButton: !!dodge,
      dodgeBottomRight: !!rect && rect.right > window.innerWidth * 0.75 && rect.bottom > window.innerHeight * 0.75,
      hint: document.getElementById('hint')?.textContent ?? '',
    };
  });
  ok(!ui.hasAttackButton, 'no attack button (attack is automatic)');
  ok(ui.hasDodgeButton && ui.dodgeBottomRight, 'touch DODGE button is at the bottom-right');
  ok(/drag/i.test(ui.hint), 'hint explains drag-to-move');

  // The real browser keyboard path queues a movement-direction dodge, not an ability.
  const beforeSpace = await page.evaluate(() => ({ x: window.__pd.session.player.pos.x }));
  await page.keyboard.down('d');
  await page.keyboard.press('Space');
  await page.waitForTimeout(45);
  const afterSpace = await page.evaluate(() => {
    const pd = window.__pd;
    const player = pd.session.player;
    const dodge = player.components.dodge;
    return {
      x: player.pos.x,
      remaining: dodge ? dodge.cooldownUntilMs - pd.session.world.timeMs : 0,
      active: dodge && dodge.activeUntilMs !== undefined ? dodge.activeUntilMs - pd.session.world.timeMs : 0,
    };
  });
  ok(afterSpace.x > beforeSpace.x && afterSpace.remaining > 0 && afterSpace.active > 0,
    'Space triggers a movement-direction dodge with invulnerability/cooldown state');
  await page.keyboard.up('d');

  // A second pointer can press DODGE while the left stick continues to supply direction.
  await page.evaluate(() => window.__pd.restart());
  await page.waitForTimeout(100);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent === 'DODGE');
    window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 11, clientX: 40, clientY: 400 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 11, clientX: 100, clientY: 400 }));
    button?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 12, clientX: 380, clientY: 800 }));
  });
  await page.waitForTimeout(45);
  const afterTouch = await page.evaluate(() => {
    const pd = window.__pd;
    const player = pd.session.player;
    const dodge = player.components.dodge;
    return {
      x: player.pos.x,
      remaining: dodge ? dodge.cooldownUntilMs - pd.session.world.timeMs : 0,
      active: dodge && dodge.activeUntilMs !== undefined ? dodge.activeUntilMs - pd.session.world.timeMs : 0,
    };
  });
  ok(afterTouch.x > 0 && afterTouch.remaining > 0 && afterTouch.active > 0,
    'bottom-right touch button dodges using the held stick direction');
  await page.evaluate(() => {
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 11, clientX: 100, clientY: 400 }));
    window.__pd.restart();
  });
  await page.waitForTimeout(100);

  // A debug scene teleport lands in the chill field and applies its status.
  await openDebug(page);
  await debugClick(page, 'Training chill');
  await closeDebug(page);
  await page.waitForTimeout(400);
  ok((await currentScene(page)) === 'training', 'debug teleport changes to training scene');
  const chillHud = await page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  ok(chillHud.includes('chilled'), 'training chill zone applies status');

  // Use the real hub portal, not just the debug scene-switch API.
  await openDebug(page);
  await debugClick(page, 'Hub training portal');
  await closeDebug(page);
  await page.waitForTimeout(400);
  ok((await currentScene(page)) === 'training', 'walking into a hub portal changes scene');

  // Pause must stop the active scene clock.
  await openDebug(page);
  await debugClick(page, 'Pause');
  const timeA = await page.evaluate(() => document.querySelector('#debug-menu div')?.textContent ?? '');
  await page.waitForTimeout(450);
  const timeB = await page.evaluate(() => document.querySelector('#debug-menu div')?.textContent ?? '');
  const timeOf = (text) => Number((text.match(/t: ([0-9.]+)s/) || [])[1] ?? -1);
  ok(timeOf(timeA) === timeOf(timeB) && timeOf(timeA) > 0, 'debug: pause stops simulation time');
  await debugClick(page, 'Pause');

  // Slow motion is a real fixed-step time scale, not just a different label.
  await debugClick(page, 'Speed 0.25×');
  const slowStart = await page.evaluate(() => window.__pd?.session.world.timeMs ?? -1);
  await page.waitForTimeout(900);
  const slowEnd = await page.evaluate(() => window.__pd?.session.world.timeMs ?? -1);
  ok(slowEnd > slowStart && slowEnd - slowStart < 500,
    `debug: 0.25× advances simulation slower than wall time (${Math.round(slowEnd - slowStart)} ms)`);
  await debugClick(page, 'Speed 1×');

  // Safe core protects against the overlapping danger circle; danger hurts outside it.
  await debugClick(page, 'Trial safe');
  await page.waitForTimeout(250);
  const safeHp = await playerHp(page);
  await page.waitForTimeout(450);
  ok((await playerHp(page)) === safeHp, 'safe core suppresses trial damage');
  await debugClick(page, 'Trial danger');
  await page.waitForTimeout(300);
  ok((await playerHp(page)) < safeHp, 'trial danger damages outside the safe core');
  await closeDebug(page);

  // Restart and verify the status debug path still uses the same pipeline.
  await openDebug(page);
  await debugClick(page, 'Restart');
  for (let i = 0; i < 5; i++) await debugClick(page, 'Apply chilled');
  await closeDebug(page);
  await page.waitForTimeout(250);
  const frozenHud = await page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  ok(frozenHud.includes('frozen'), 'five chill applications produce frozen status');

  // Far-camera regression: the player must remain painted away from the origin.
  await openDebug(page);
  await debugClick(page, 'Far corner');
  await closeDebug(page);
  await page.waitForTimeout(350);
  const farShot = await page.screenshot();
  const blueCount = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await new Promise((resolve) => { image.onload = resolve; });
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (b > 150 && b > r + 50 && g < 170) count += 1;
    }
    return count;
  }, farShot.toString('base64'));
  ok(blueCount > 30, `player remains rendered in the far corner (blue px=${blueCount})`);

  const painted = await page.evaluate(() => {
    const canvas = document.getElementById('game');
    if (!canvas) return false;
    try {
      return !!canvas.getContext('webgl2');
    } catch {
      return false;
    }
  });
  ok(painted, 'canvas uses WebGL2 (the 3D renderer), including on touch devices');

  // The old boss court is a separate, fully simulated portal scene with map labels.
  // Use the real hub portal so this also covers the visible central portal layout.
  await openDebug(page);
  await debugClick(page, 'Hub boss portal');
  await closeDebug(page);
  await page.waitForTimeout(350);
  ok((await currentScene(page)) === 'boss', 'hub opens the separate legacy boss arena');
  const bossBoot = await page.evaluate(() => ({
    hud: document.querySelector('.hud')?.textContent ?? '',
    labels: window.__pd.getView().labels?.map((label) => label.text) ?? [],
    bossKind: window.__pd.session.scenes.get('boss')?.field?.boss.kind ?? 'missing',
    armed: window.__pd.session.scenes.get('boss')?.field?.fight.armed ?? true,
    pitDepths: window.__pd.getView().zones.filter((zone) => zone.color === 'pit').map((zone) => zone.depth),
    compactBoss: (() => {
      const actor = window.__pd.getView().actors.find((item) => item.kind === 'boss');
      return actor ? { ai: actor.ai, base: actor.base, hp: actor.hp, maxHp: actor.maxHp } : null;
    })(),
  }));
  ok(bossBoot.hud.includes('Legacy boss arena'), 'boss arena HUD identifies the legacy scene');
  ok(bossBoot.labels.some((text) => text.includes('BOSS COURT')), 'map labels include the boss court sign');
  ok(bossBoot.bossKind === 'boss' && bossBoot.armed === false, 'legacy boss starts dormant outside the court');
  ok(bossBoot.pitDepths.length === 2 && bossBoot.pitDepths.every((depth) => depth === 0.8),
    'boss room exposes two dark visual pit zones with depth styling');
  ok(bossBoot.compactBoss?.ai === 'full' && bossBoot.compactBoss?.base === 'warden'
    && bossBoot.compactBoss?.hp === 1600 && bossBoot.compactBoss?.maxHp === 1600,
  'boss view exposes compact live AI/base/HP metadata');

  await openDebug(page);
  await debugClick(page, 'Boss court');
  await closeDebug(page);
  await page.waitForTimeout(500);
  const bossFight = await page.evaluate(() => {
    const field = window.__pd.session.scenes.get('boss')?.field;
    return {
      armed: field?.fight.armed ?? false,
      attack: field?.ctl.attack?.patternId ?? null,
      ai: document.querySelector('[data-hud-key="AI"]')?.textContent ?? '',
      hudHeight: document.querySelector('.hud')?.getBoundingClientRect().height ?? 0,
    };
  });
  ok(bossFight.armed === true, 'entering the old court arms the boss fight');
  ok(bossFight.attack !== null, 'legacy boss AI starts a telegraph');
  ok(/AI:/.test(bossFight.ai) && /(telegraph|active|recovery)/.test(bossFight.ai),
    'HUD shows the live AI pattern and stage');
  ok(bossFight.hudHeight > 0 && bossFight.hudHeight < 260,
    `boss HUD remains compact on a phone (${Math.round(bossFight.hudHeight)} px)`);

  await openDebug(page);
  const aiControls = await page.evaluate(() => {
    const select = document.querySelector('#debug-menu select[data-debug-ai-select]');
    const options = select ? Array.from(select.options) : [];
    const option = options.find((item) => item.value === 'slam')
      ?? options.find((item) => !item.textContent?.includes('(background)'))
      ?? options[0];
    if (select && option) select.value = option.value;
    const force = [...document.querySelectorAll('#debug-menu button')]
      .find((item) => item.textContent === 'Force next main');
    force?.click();
    const field = window.__pd?.session.scenes.get('boss')?.field;
    const forced = field?.ctl.forceNextPattern ?? null;
    const clear = [...document.querySelectorAll('#debug-menu button')]
      .find((item) => item.textContent === 'Clear forced patterns');
    clear?.click();
    return { selected: option?.value ?? null, forced, cleared: field?.ctl.forceNextPattern ?? null };
  });
  ok(aiControls.selected !== null && aiControls.forced === aiControls.selected,
    'debug AI button queues the selected existing main pattern');
  ok(aiControls.cleared === null, 'debug AI clear button removes forced pattern hooks');
  await debugClick(page, 'Boss arena spawn');
  await closeDebug(page);
  await page.waitForTimeout(400);
  ok((await currentScene(page)) === 'hub', 'boss return portal brings the player back to the hub');

  // Q10 elite arena: the same controller/patterns without boss phases.
  await openDebug(page);
  await debugClick(page, 'Hub elite portal');
  await closeDebug(page);
  await page.waitForTimeout(350);
  ok((await currentScene(page)) === 'elite', 'hub opens the Q10 elite arena');
  const eliteBoot = await page.evaluate(() => {
    const field = window.__pd.session.scenes.get('elite')?.field;
    return {
      hud: document.querySelector('.hud')?.textContent ?? '',
      labels: window.__pd.getView().labels?.map((label) => label.text) ?? [],
      kind: field?.boss.kind ?? 'missing',
      phase: field?.boss.phase ?? null,
      phaseLess: field?.ctl.phaseLess ?? false,
      triggers: field?.ctl.phaseTriggers.length ?? -1,
      armed: field?.fight.armed ?? true,
    };
  });
  ok(eliteBoot.hud.includes('Elite arena') && eliteBoot.labels.some((text) => text.includes('NO BOSS PHASES')),
    'elite HUD and map labels identify the phase-less arena');
  ok(eliteBoot.kind === 'elite' && eliteBoot.phase === null && eliteBoot.phaseLess && eliteBoot.triggers === 0 && eliteBoot.armed === false,
    'elite starts dormant with no actor phase or boss phase triggers');

  await openDebug(page);
  await debugClick(page, 'Elite court');
  await closeDebug(page);
  await page.waitForTimeout(500);
  const eliteFight = await page.evaluate(() => {
    const field = window.__pd.session.scenes.get('elite')?.field;
    return {
      armed: field?.fight.armed ?? false,
      attack: field?.ctl.attack?.patternId ?? null,
      phase: field?.boss.phase ?? null,
      ai: document.querySelector('[data-hud-key="AI"]')?.textContent ?? '',
      eliteHud: document.querySelector('[data-hud-key="Elite"]')?.textContent ?? '',
      hudHeight: document.querySelector('.hud')?.getBoundingClientRect().height ?? 0,
    };
  });
  ok(eliteFight.armed && eliteFight.attack !== null && eliteFight.phase === null,
    'elite arms and starts a telegraph without a boss phase');
  ok(/telegraph|active|recovery/.test(eliteFight.ai) && eliteFight.eliteHud.includes('no boss phases')
    && eliteFight.hudHeight > 0 && eliteFight.hudHeight < 260,
  'elite AI/HUD remains live and compact on a phone');

  await openDebug(page);
  const eliteAiControls = await page.evaluate(() => {
    const select = document.querySelector('#debug-menu select[data-debug-ai-select]');
    const option = select ? Array.from(select.options).find((item) => item.value === 'nova') : null;
    if (select && option) select.value = option.value;
    const force = [...document.querySelectorAll('#debug-menu button')]
      .find((item) => item.textContent === 'Force next main');
    force?.click();
    const field = window.__pd?.session.scenes.get('elite')?.field;
    const forced = field?.ctl.forceNextPattern ?? null;
    const clear = [...document.querySelectorAll('#debug-menu button')]
      .find((item) => item.textContent === 'Clear forced patterns');
    clear?.click();
    const note = document.querySelector('#debug-menu details[data-debug-section="Boss AI"] div')?.textContent ?? '';
    return { selected: option?.value ?? null, forced, cleared: field?.ctl.forceNextPattern ?? null, note };
  });
  ok(eliteAiControls.selected === 'nova' && eliteAiControls.forced === 'nova' && eliteAiControls.cleared === null,
    'debug AI exposes and forces a former phase-3 pattern for the elite');
  ok(eliteAiControls.note.includes('no boss phases'), 'elite debug readout explicitly reports no boss phases');
  await debugClick(page, 'Elite arena spawn');
  await closeDebug(page);
  await page.waitForTimeout(400);
  ok((await currentScene(page)) === 'hub', 'elite return portal brings the player back to the hub');

  // The separate manual range is reachable through its real hub portal. Pause
  // before using debug combat buttons so the pure-damage assertion is exact.
  await openDebug(page);
  await debugClick(page, 'Hub manual portal');
  await closeDebug(page);
  await page.waitForTimeout(400);
  ok((await currentScene(page)) === 'manual', 'hub opens the separate manual test range');
  const manualBoot = await page.evaluate(() => ({
    hud: document.querySelector('.hud')?.textContent ?? '',
    targetDefs: window.__pd.session.targets.map((target) => target.defId),
    zones: window.__pd.session.scenes.get('manual')?.def.zones?.map((zone) => zone.kind) ?? [],
  }));
  ok(manualBoot.hud.includes('Manual test range'), 'manual range HUD identifies the new location');
  ok(manualBoot.targetDefs.length === 0, 'manual range starts with no ordinary enemy placements (debug-only spawning)');
  ok(manualBoot.zones.includes('status') && manualBoot.zones.includes('damage') && manualBoot.zones.includes('safe'), 'manual range includes status, damage and safe polygons');

  await openDebug(page);
  await debugClick(page, 'Pause');
  await debugClick(page, 'Manual deformation bay');
  await debugClick(page, 'Raise temporary wall (TTL)');
  const deformation = await page.evaluate(() => {
    const session = window.__pd.session;
    const walls = (session.world.obstacles ?? []).filter((obstacle) => obstacle.id.startsWith('manual_deform_'));
    return { scene: session.currentSceneId, count: walls.length, expiring: walls.every((wall) => wall.expiresAtMs !== undefined) };
  });
  ok(deformation.scene === 'manual' && deformation.count > 0 && deformation.expiring,
    'manual debug action raises a real TTL temporary wall');
  await debugClick(page, 'Clear deformation');
  await debugClick(page, 'Manual summon pad');
  await debugClick(page, 'Summon Adjutant');
  await debugClick(page, 'Summon Dummy');
  const basicDebug = await page.evaluate(() => {
    const session = window.__pd.session;
    const dummy = session.targets.find((target) => target.defId === 'training_dummy');
    const controller = dummy ? session.scenes.get('manual')?.aiControllers.get(dummy.id) : undefined;
    return dummy && controller ? { id: dummy.id, profile: controller.aiProfile, patterns: controller.patternIds } : null;
  });
  ok(basicDebug?.profile === 'basic' && basicDebug.patterns?.includes('cleave'),
    'debug button summons a live basic-AI ordinary enemy');
  const compactInfo = await page.evaluate((id) => {
    const actor = window.__pd.getView().actors.find((item) => item.id === id);
    return actor ? { ai: actor.ai, base: actor.base, hp: actor.hp, maxHp: actor.maxHp } : null;
  }, basicDebug?.id);
  ok(compactInfo?.ai === 'basic' && compactInfo?.base === 'training_dummy'
    && compactInfo?.hp === 60 && compactInfo?.maxHp === 60,
  'summoned enemy view exposes compact live AI/base/HP metadata');
  const summoned = await page.evaluate(() => {
    const session = window.__pd.session;
    const instance = [...(session.world.summons?.byId.values() ?? [])].at(-1);
    return instance ? { id: instance.id, kind: instance.kind, target: session.targets.some((target) => target.id === instance.id) } : null;
  });
  ok(summoned?.kind === 'minion' && summoned.target, 'debug button summons an existing adjutant and registers it as a target');
  const enemyBeforeDebugDamage = await page.evaluate(() => {
    const session = window.__pd.session;
    const target = session.targets.find((item) =>
      item.alive && item.team === 'enemy' && session.world.actors.get(item.id) === item,
    );
    return target ? { id: target.id, hp: target.hp } : null;
  });
  await debugClick(page, 'Damage enemy pure 25');
  const enemyAfterDebugDamage = await page.evaluate((id) => {
    const target = window.__pd.session.targets.find((item) => item.id === id);
    return target?.hp ?? -1;
  }, enemyBeforeDebugDamage?.id);
  ok(enemyBeforeDebugDamage !== null && enemyBeforeDebugDamage.hp - enemyAfterDebugDamage === 25,
    `debug enemy damage uses the existing combat pipeline (${JSON.stringify({ before: enemyBeforeDebugDamage, after: enemyAfterDebugDamage })})`);
  await debugClick(page, 'Apply cursed to target');
  await debugClick(page, 'Apply blessed to self');
  await debugClick(page, 'Enemy curses player');
  const manualStatuses = await page.evaluate(() => {
    const session = window.__pd.session;
    const playerStatuses = session.player.components.statuses?.map((status) => status.statusId) ?? [];
    const cursedTargets = session.targets.filter((target) => target.components.statuses?.some((status) => status.statusId === 'cursed')).length;
    return { playerStatuses, cursedTargets };
  });
  ok(manualStatuses.playerStatuses.includes('blessed') && manualStatuses.playerStatuses.includes('cursed'), 'debug buttons apply blessed and enemy-sourced cursed through explicit events');
  ok(manualStatuses.cursedTargets > 0, 'player-sourced cursed applies to an opposing-faction target');
  const hpBeforePure = await playerHp(page);
  await debugClick(page, 'Damage self pure 25');
  const hpAfterPure = await playerHp(page);
  ok(hpBeforePure - hpAfterPure === 25, 'pure damage keeps its exemption while cursed/blessed are active');
  await debugClick(page, 'Clear player statuses');
  const clearedStatuses = await page.evaluate(() =>
    (window.__pd.session.player.components.statuses ?? []).filter((status) => status.remainingMs > 0),
  );
  ok(clearedStatuses.length === 0, `debug status clear uses explicit status removal (${JSON.stringify(clearedStatuses)})`);
  await debugClick(page, 'Pause');
  await closeDebug(page);

  // Browser persistence uses the same JSON snapshot as the unit tests, including
  // actors that are currently suspended in an unloaded chunk.
  const saveLoad = await page.evaluate(() => {
    const pd = window.__pd;
    pd.goToScene('manual');
    const dummy = pd.session.targets.find((target) => target.defId === 'training_dummy');
    const dummyId = dummy?.id;
    if (dummy) dummy.hp = 17;
    // Move away from the debug summon so the save includes a suspended AI actor.
    pd.session.player.pos = { x: 25, y: 20 };
    pd.save();
    pd.restart();
    const restartedScene = pd.session.currentSceneId;
    pd.load();
    const restored = pd.session;
    const manual = restored.scenes.get('manual');
    return {
      restartedScene,
      scene: restored.currentSceneId,
      hp: manual?.targets.find((target) => target.id === dummyId)?.hp,
      suspended: dummyId ? manual?.suspendedActors.has(dummyId) : false,
      aiController: dummyId ? manual?.aiControllers.has(dummyId) : false,
    };
  });
  ok(saveLoad.restartedScene === 'hub' && saveLoad.scene === 'manual' && saveLoad.hp === 17
    && saveLoad.suspended && saveLoad.aiController,
  'localStorage save → restart → load restores scene, suspended actor and AI controller state');

  // Exercise the authored recursive chain in the real browser scene loop. The
  // observer applies frozen during cleave's telegraph, just like the live unit
  // integration regression, and records the actual cast transitions.
  await page.evaluate(() => {
    window.__pd.restart();
    window.__pd.goToScene('manual');
  });
  await page.waitForTimeout(100);
  await openDebug(page);
  await debugClick(page, 'Pause');
  await debugClick(page, 'Summon Boss entity');
  const chainSetup = await page.evaluate(() => {
    const session = window.__pd.session;
    const scene = session.scenes.get('manual');
    const warden = session.targets.find((target) => target.defId === 'warden');
    const controller = warden ? scene?.aiControllers.get(warden.id) : undefined;
    if (!warden || !controller) return null;
    session.chunkLoading = false;
    session.player.pos = { x: 0, y: 0 };
    session.player.hp = 100_000;
    session.player.maxHp = 100_000;
    session.attackCooldownMs = 1_000_000_000;
    warden.pos = { x: 8, y: 0 };
    warden.speed = 0;
    controller.forceNextPattern = 'hook';
    const probe = {
      started: [],
      previous: null,
      frozen: false,
      quakeChain: false,
      quakeActive: false,
      timer: null,
    };
    probe.timer = setInterval(() => {
      const attack = controller.attack;
      if (attack && attack !== probe.previous) {
        probe.started.push(attack.patternId);
        probe.previous = attack;
      }
      if (!probe.frozen && attack?.patternId === 'cleave' && attack.stage === 'telegraph') {
        const result = session.pipe.resolveEvent(session.world, {
          kind: 'statusApply',
          sourceId: 'debug',
          targetId: 'player',
          statusId: 'frozen',
        });
        probe.frozen = result.applied === true;
      }
      if (attack?.patternId === 'quake' && attack.stage === 'telegraph') {
        probe.quakeChain = controller.lastDecision?.viaChain === true;
      }
      if (attack?.patternId === 'quake' && attack.stage === 'active' && attack.detonated) {
        probe.quakeActive = true;
      }
    }, 10);
    window.__chainProbe = probe;
    return { id: warden.id, profile: controller.aiProfile };
  });
  ok(chainSetup?.profile === 'full', 'browser debug warden uses full AI');
  await debugClick(page, 'Pause');
  await closeDebug(page);
  await page.waitForFunction(() => window.__chainProbe?.quakeActive === true, undefined, { timeout: 15_000 });
  const chain = await page.evaluate(() => {
    const probe = window.__chainProbe;
    clearInterval(probe.timer);
    delete window.__chainProbe;
    return {
      started: probe.started,
      frozen: probe.frozen,
      quakeChain: probe.quakeChain,
      quakeActive: probe.quakeActive,
    };
  });
  ok(chain.frozen && chain.quakeChain && chain.quakeActive
    && chain.started.slice(0, 3).join('→') === 'hook→cleave→quake',
  'browser live AI executes hook → cleave → quake through the combat pipeline');

  // P1 browser vertical slice: a real non-melee player projectile, then automatic
  // acquisition pads and the bounded owned-skill chain. No ability action is sent.
  await page.evaluate(() => {
    window.__pd.restart();
    window.__pd.goToScene('manual');
  });
  await page.waitForTimeout(100);
  await openDebug(page);
  await debugClick(page, 'Summon Dummy');
  await closeDebug(page);
  const projectileSetup = await page.evaluate(() => {
    const session = window.__pd.session;
    session.chunkLoading = false;
    const dummy = session.targets.find((target) => target.defId === 'training_dummy');
    if (!dummy) return null;
    session.scenes.get('manual')?.aiControllers.delete(dummy.id);
    dummy.components.ai = undefined;
    dummy.pos = { x: 0, y: 0 };
    dummy.speed = 0;
    dummy.hp = 100_000;
    dummy.maxHp = 100_000;
    session.player.pos = { x: -5, y: 0 };
    session.player.hp = 100_000;
    session.player.maxHp = 100_000;
    session.attackCooldownMs = 1_000_000_000;
    const probe = { seen: [], timer: null };
    probe.timer = setInterval(() => {
      for (const projectile of session.world.projectiles ?? []) {
        if (!probe.seen.includes(projectile.abilityId)) probe.seen.push(projectile.abilityId);
      }
    }, 5);
    window.__projectileProbe = probe;
    return { id: dummy.id };
  });
  ok(!!projectileSetup, 'browser projectile probe has a live debug target');
  await page.waitForFunction(() => window.__projectileProbe?.seen.includes('arc_bolt'), undefined, { timeout: 5000 });
  const projectileResult = await page.evaluate(() => {
    const probe = window.__projectileProbe;
    clearInterval(probe.timer);
    delete window.__projectileProbe;
    return { seen: probe.seen };
  });
  ok(projectileResult.seen.includes('arc_bolt'), 'browser live scene creates an actual non-melee arc_bolt projectile');

  // Step onto the two authored acquisition pads. Leaving and re-entering is the
  // only reacquisition route; there are no ability buttons/hotkeys in this path.
  await page.evaluate(() => { window.__pd.session.player.pos = { x: -22, y: -20 }; });
  await page.waitForFunction(() => window.__pd.session.player.components.skillset?.skills.ember_ward?.level === 1, undefined, { timeout: 3000 });
  await page.evaluate(() => { window.__pd.session.player.pos = { x: 0, y: 0 }; });
  await page.waitForTimeout(80);
  await page.evaluate(() => { window.__pd.session.player.pos = { x: -15, y: -20 }; });
  await page.waitForFunction(() => {
    const skills = window.__pd.session.player.components.skillset?.skills;
    return skills?.frost_bolt?.level === 1 && !!skills.arc_surge && !!skills.tempest_surge;
  }, undefined, { timeout: 3000 });
  const acquisition = await page.evaluate(() => {
    const session = window.__pd.session;
    const skills = session.player.components.skillset?.skills ?? {};
    return {
      ember: skills.ember_ward?.level ?? 0,
      frost: skills.frost_bolt?.level ?? 0,
      arc: skills.arc_surge?.depth ?? 0,
      tempest: skills.tempest_surge?.depth ?? 0,
      crafts: session.player.components.skillset?.synergyCrafts ?? 0,
      abilityButtons: [...document.querySelectorAll('button')]
        .map((button) => button.textContent ?? '')
        .filter((text) => /frost_bolt|arc_surge|tempest_surge|ember_ward/.test(text)),
    };
  });
  ok(acquisition.ember === 1 && acquisition.frost === 1 && acquisition.arc === 1 && acquisition.tempest === 2
    && acquisition.crafts === 2 && acquisition.abilityButtons.length === 0,
  'browser skill pads acquire passively and craft only the bounded authored synergy chain');

  // Re-position the same target and observe the owned automatic projectile skills.
  await page.evaluate(() => {
    const session = window.__pd.session;
    const dummy = session.targets.find((target) => target.defId === 'training_dummy');
    if (dummy) {
      dummy.pos = { x: 0, y: 0 };
      dummy.hp = 100_000;
      dummy.maxHp = 100_000;
    }
    session.player.pos = { x: -5, y: 0 };
    session.player.components.abilities ??= { cooldowns: {} };
    session.player.components.abilities.cooldowns.arc_bolt = Number.MAX_SAFE_INTEGER;
    session.attackCooldownMs = 1_000_000_000;
    const probe = { seen: [], timer: null };
    probe.timer = setInterval(() => {
      for (const projectile of session.world.projectiles ?? []) {
        if (!probe.seen.includes(projectile.abilityId)) probe.seen.push(projectile.abilityId);
      }
    }, 5);
    window.__skillProjectileProbe = probe;
  });
  await page.waitForFunction(() => {
    const seen = window.__skillProjectileProbe?.seen ?? [];
    return seen.includes('frost_bolt') && seen.includes('arc_surge') && seen.includes('tempest_surge');
  }, undefined, { timeout: 8000 });
  const skillProjectiles = await page.evaluate(() => {
    const probe = window.__skillProjectileProbe;
    clearInterval(probe.timer);
    delete window.__skillProjectileProbe;
    return probe.seen;
  });
  ok(skillProjectiles.includes('frost_bolt') && skillProjectiles.includes('arc_surge') && skillProjectiles.includes('tempest_surge'),
    'browser owned skills automatically fire projectile follow-ups without player input');

  const progressionSave = await page.evaluate(() => {
    const pd = window.__pd;
    pd.save();
    pd.restart();
    pd.load();
    const skills = pd.session.player.components.skillset?.skills ?? {};
    return {
      ember: skills.ember_ward?.level ?? 0,
      frost: skills.frost_bolt?.level ?? 0,
      arc: !!skills.arc_surge,
      tempest: !!skills.tempest_surge,
      crafts: pd.session.player.components.skillset?.synergyCrafts ?? 0,
    };
  });
  ok(progressionSave.ember === 1 && progressionSave.frost === 1 && progressionSave.arc && progressionSave.tempest
    && progressionSave.crafts === 2, 'browser save/load preserves owned levels and bounded synergy state');

  await browser.close();
} finally {
  server.kill();
}

if (failures.length) {
  console.error(`\n${failures.length} browser smoke check(s) failed`);
  process.exit(1);
}
console.log('\nall browser smoke checks passed');
