import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRenderer2D } from '../../game/render/renderer2d.js';
import { feedbackEntries } from '../../game/feedback-view.js';
import type { ViewState } from '../../game/view-state.js';

test('Canvas2D draws source-linked hit/death feedback without text labels', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { devicePixelRatio: 1, innerWidth: 640, innerHeight: 480 },
  });
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const context = {
    fillStyle: '', strokeStyle: '', globalAlpha: 1, lineWidth: 1,
    setTransform(...args: unknown[]) { calls.push({ method: 'setTransform', args }); },
    fillRect(...args: unknown[]) { calls.push({ method: 'fillRect', args }); },
    strokeRect(...args: unknown[]) { calls.push({ method: 'strokeRect', args }); },
    save() {}, restore() {}, translate() {}, rotate() {}, beginPath() {},
    rect() {}, ellipse() {}, closePath() {},
    moveTo(...args: unknown[]) { calls.push({ method: 'moveTo', args }); },
    lineTo(...args: unknown[]) { calls.push({ method: 'lineTo', args }); },
    fill(...args: unknown[]) { calls.push({ method: 'fill', args }); },
    stroke(...args: unknown[]) { calls.push({ method: 'stroke', args }); },
    arc(...args: unknown[]) { calls.push({ method: 'arc', args }); },
    setLineDash(...args: unknown[]) { calls.push({ method: 'setLineDash', args }); },
    fillText(...args: unknown[]) { calls.push({ method: 'fillText', args }); },
    strokeText() {},
  };
  const canvas = { width: 0, height: 0, getContext: () => context } as unknown as HTMLCanvasElement;
  const feedback: NonNullable<ViewState['combatFeedback']>[number] = {
    id: 'hit-1', eventKind: 'damage', sourceId: 'enemy', targetId: 'player',
    abilityId: 'adjutant_hit', abilityKind: 'melee', lethal: true,
    x: 2, y: 3, z: 0, sourceX: -2, sourceY: -1, sourceZ: 0,
    color: 0xef4444, startedAtMs: 0, durationMs: 650, progress: 0.25, remainingMs: 488,
  };
  try {
    const renderer = createRenderer2D(canvas);
    renderer.render({
      arena: { w: 18, h: 12 }, focus: { x: 0, y: 0 }, timeMs: 100,
      actors: [], zones: [], walls: [], combatFeedback: [feedback],
      hud: { title: 'test', lines: [], msg: '' },
    });
    assert.ok(calls.some((call) => call.method === 'arc'), 'death ring is drawn');
    assert.ok(calls.some((call) => call.method === 'lineTo'), 'source-to-target attribution line is drawn');
    assert.equal(calls.filter((call) => call.method === 'fillText').length, 0, 'feedback uses shapes, not text');
    renderer.dispose();
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
});

test('feedback view adds targeted hero activation cues but not duplicate self rings', () => {
  const base: ViewState = {
    arena: { w: 18, h: 12 }, focus: { x: 0, y: 0 }, timeMs: 0,
    actors: [{
      id: 'player', kind: 'player', x: 1, y: 2, half: 0.5, color: 0x3b82f6, alive: true,
      heroFeedback: {
        color: 0x67e8f9, progress: 0.4, abilityId: 'arc_bolt', kind: 'projectile',
        targetId: 'enemy', targetPos: { x: 4, y: 5 },
      },
    }],
    zones: [], walls: [], hud: { title: 'test', lines: [], msg: '' },
  };
  const entries = feedbackEntries(base);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].eventKind, 'activation');
  assert.equal(entries[0].abilityKind, 'projectile');
  assert.deepEqual({ x: entries[0].x, y: entries[0].y }, { x: 4, y: 5 });
  assert.equal(entries[0].sourceX, 1);

  const self = structuredClone(base);
  self.actors[0].heroFeedback = { color: 0x4ade80, progress: 0.2, kind: 'support', targetId: 'player' };
  assert.deepEqual(feedbackEntries(self), [], 'self buffs retain the existing actor ring');
});
