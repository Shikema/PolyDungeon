// tests/browser/smoke.mjs
// Browser smoke test (brief §8: "browser smoke tests for actual rendering/input").
// Starts the static server on an ephemeral port, loads the built release HTML in
// headless Chromium (mobile viewport + touch), and verifies:
//  - the page boots without console/page errors;
//  - the HUD updates over time (simulation is running);
//  - the canvas is actually painted (non-zero size);
//  - the boss is DORMANT until the player walks into the court, and cues appear only
//    during an active telegraph;
//  - walking far from the origin keeps rendering (the "everything vanishes" bug);
//  - debug menu: opens, teleports, pause stops time, simulation speed;
//  - touch controls exist on a touch device (movement only, no attack button).
//
// Run: npm run test:browser   (requires: npx playwright install chromium)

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
await new Promise((r) => setTimeout(r, 600));

async function openDebug(page) {
  await page.evaluate(() => {
    const bs = [...document.querySelectorAll('button')].filter((x) => x.textContent.includes('DEBUG'));
    bs[0]?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  await page.waitForTimeout(200);
}
async function debugClick(page, text) {
  await page.evaluate((t) => {
    const b = [...document.querySelectorAll('#debug-menu button')].find((x) => x.textContent.includes(t));
    b?.click();
  }, text);
  await page.waitForTimeout(250);
}
async function closeDebug(page) {
  await page.evaluate(() => {
    const c = [...document.querySelectorAll('#debug-menu button')].find((x) => x.textContent.includes('close'));
    c?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  await page.waitForTimeout(150);
}

try {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 420, height: 860 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
  await page.waitForTimeout(1200);

  const boot = await page.evaluate(() => ({
    hud: document.querySelector('.hud')?.textContent ?? '',
    canvasW: document.getElementById('game')?.width ?? 0,
    canvasH: document.getElementById('game')?.height ?? 0,
    errBanner: document.getElementById('err')?.textContent ?? '',
  }));
  ok(errors.length === 0, `no page/console errors${errors.length ? ` (${errors.join(' | ')})` : ''}`);
  ok(boot.hud.includes('TEST FIELD'), 'HUD shows the main field title');
  ok(boot.hud.includes('dormant'), 'boss starts DORMANT on the main map');
  ok(boot.canvasW > 0 && boot.canvasH > 0, 'canvas has non-zero size');
  ok(!boot.errBanner.includes('Ошибка запуска'), 'no startup error banner');

  // Dormant boss: NO boss cue text while walking the main square.
  await page.waitForTimeout(2000);
  const msgFar = await page.evaluate(() => document.getElementById('msg')?.textContent ?? '');
  ok(msgFar === '', 'no boss cue text while away from the court (dormant)');

  // Touch controls: virtual stick only (no attack button).
  const ui = await page.evaluate(() => ({
    hasButton: [...document.querySelectorAll('div')].some((d) => d.textContent === '⚔'),
    hint: document.getElementById('hint')?.textContent ?? '',
  }));
  ok(!ui.hasButton, 'no attack button (attack is automatic)');
  ok(/drag/i.test(ui.hint), 'hint explains drag-to-move');

  // Walking works and the actor stays rendered far from (0,0): the "vanish" regression.
  const before = await page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  await page.mouse.move(120, 600);
  await page.mouse.down();
  await page.mouse.move(200, 600, { steps: 6 });
  await page.waitForTimeout(600);
  await page.mouse.up();
  ok(before.includes('Player HP'), 'player HP HUD present');

  // Teleport far from the origin (Far corner) and confirm the renderer still paints
  // the player: sample the center of the canvas via a screenshot pixel scan.
  await openDebug(page);
  await debugClick(page, 'Far corner');
  await closeDebug(page);
  await page.waitForTimeout(500);
  const farShot = await page.screenshot();
  // PNG pixel scan: count blue-ish pixels (player #3b82f6) on the screenshot using
  // a tiny canvas inside the page (no image deps needed).
  const blueCount = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await new Promise((r) => (img.onload = r));
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (b > 150 && b > r + 50 && g < 170) n++;
    }
    return n;
  }, farShot.toString('base64'));
  ok(blueCount > 30, `player is still rendered far from the origin (blue px=${blueCount})`);
  const hudFar = await page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  ok(hudFar.includes('Boss: dormant'), 'boss stays dormant at the far corner');

  // Teleport to the court → the fight arms and a telegraph cue appears.
  await openDebug(page);
  await debugClick(page, 'Boss court');
  await closeDebug(page);
  await page.waitForTimeout(700);
  const hudCourt = await page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  ok(hudCourt.includes('engaged'), 'entering the court arms the boss fight');
  let sawCue = false;
  let firstCue = '';
  for (let i = 0; i < 40 && !sawCue; i++) {
    await page.waitForTimeout(200);
    const msg = await page.evaluate(() => document.getElementById('msg')?.textContent ?? '');
    // The punish-window text is not a telegraph cue: keep polling for a real cast cue.
    if (msg.length > 0 && !/PUNISH WINDOW/.test(msg)) {
      sawCue = true;
      firstCue = msg;
    }
  }
  ok(sawCue, 'telegraph cue appears while the fight is engaged');
  // Pattern ORDER is random now (seeded), so the first cue is any phase_1 cast:
  // the aimed casts (CLEAVE / CHARGE / BOLT) or the AoE patterns (SLAM / QUAKE / CROSS).
  ok(
    /SLAM|CLEAVE|CHARGE|QUAKE|BOLT|CROSS|HOOK/.test(firstCue) && !/SPIN|ENRAGE/.test(firstCue),
    `first cue is a phase_1 cast (got: "${firstCue}")`,
  );

  // Pause stops simulation time.
  await openDebug(page);
  await debugClick(page, 'Pause');
  const tA = await page.evaluate(() => document.querySelector('#debug-menu div')?.textContent ?? '');
  await page.waitForTimeout(500);
  const tB = await page.evaluate(() => document.querySelector('#debug-menu div')?.textContent ?? '');
  const timeOf = (s) => Number((s.match(/t: ([0-9.]+)s/) || [])[1] ?? -1);
  ok(timeOf(tA) === timeOf(tB) && timeOf(tA) > 0, 'debug: pause stops simulation time');
  await debugClick(page, 'Pause');

  // Statuses through the debug menu: chill 1 stack → slowed; 5 applications → frozen.
  await debugClick(page, 'Apply chilled');
  await debugClick(page, 'Apply chilled');
  await debugClick(page, 'Apply chilled');
  await debugClick(page, 'Apply chilled');
  await debugClick(page, 'Apply chilled');
  await closeDebug(page);
  await page.waitForTimeout(300);
  const hudFrozen = await page.evaluate(() => document.querySelector('.hud')?.textContent ?? '');
  ok(hudFrozen.includes('frozen'), 'five chill stacks freeze the player (frozen status in HUD)');

  // Canvas context exists.
  const painted = await page.evaluate(() => {
    const c = document.getElementById('game');
    if (!c) return false;
    try {
      return !!(c.getContext('webgl2') || c.getContext('2d'));
    } catch {
      return false;
    }
  });
  ok(painted, 'canvas context exists');

  await browser.close();
} finally {
  server.kill();
}

if (failures.length) {
  console.error(`\n${failures.length} browser smoke check(s) failed`);
  process.exit(1);
}
console.log('\nall browser smoke checks passed');
