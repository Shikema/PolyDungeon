import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_GAME_SETTINGS,
  SETTINGS_STORAGE_KEY,
  loadGameSettings,
  normalizeGameSettings,
  noFlashing,
  saveGameSettings,
  type SettingsStorage,
} from '../../game/settings.js';
import { createField, stepField } from '../../game/field.js';
import { fieldView } from '../../game/field-view.js';
import { BOSS_COURT } from '../../game/content/field.js';
import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';

function memoryStorage(): SettingsStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

test('settings defaults and malformed persisted values are safe', () => {
  assert.deepEqual(loadGameSettings(memoryStorage()), { ...DEFAULT_GAME_SETTINGS });
  assert.deepEqual(normalizeGameSettings(null), { ...DEFAULT_GAME_SETTINGS });
  assert.deepEqual(normalizeGameSettings({ audio: 'yes', haptics: false, flashing: 'no-flashing' }), {
    audio: true,
    haptics: false,
    invertControls: false,
    flashing: 'no-flashing',
  });
  assert.equal(noFlashing(normalizeGameSettings({ flashing: 'no-flashing' })), true);
  assert.equal(noFlashing(normalizeGameSettings({ flashing: 'unknown' })), false);
});

test('no-flashing freezes telegraph opacity without removing zones or hints', () => {
  const field = createField();
  field.ctl.forceNextPattern = 'cleave';
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  stepField(field, [{ actorId: 'player', moveX: 0, moveY: 0 }]);
  assert.ok(field.ctl.attack, 'the forced boss cast should be active');
  const first = fieldView(field, { noFlashing: true });
  const firstOpacities = first.zones.filter((zone) => zone.color === 'danger').map((zone) => zone.opacity);
  const firstHint = first.hud.msg;
  field.world.timeMs += FIXED_STEP_MS * 20;
  const second = fieldView(field, { noFlashing: true });
  assert.equal(first.flashing, 'no-flashing');
  assert.equal(first.noFlashing, true);
  assert.deepEqual(
    second.zones.filter((zone) => zone.color === 'danger').map((zone) => zone.opacity),
    firstOpacities,
  );
  assert.ok(firstOpacities.length > 0);
  assert.equal(second.hud.msg, firstHint);
});

test('settings storage round trip preserves the explicit no-flashing mode', () => {
  const storage = memoryStorage();
  const settings = normalizeGameSettings({
    audio: false,
    haptics: false,
    invertControls: true,
    flashing: 'no-flashing',
  });
  saveGameSettings(settings, storage);
  assert.ok(storage.values.has(SETTINGS_STORAGE_KEY));
  assert.deepEqual(loadGameSettings(storage), settings);
});
