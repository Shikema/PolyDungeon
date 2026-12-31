// tests/unit/assembly-render.test.ts
// Canvas2D adapter coverage without a browser: verify that ViewActor.parts produces
// primitive draw operations and that actors without parts keep the old square path.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRenderer2D } from '../../game/render/renderer2d.js';
import type { ViewState } from '../../game/view-state.js';

interface DrawCall { method: string; args: unknown[]; color?: string }

function fakeCanvas(): { canvas: HTMLCanvasElement; calls: DrawCall[] } {
  const calls: DrawCall[] = [];
  const context = {
    fillStyle: '', strokeStyle: '', globalAlpha: 1, lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    setTransform(...args: unknown[]) { calls.push({ method: 'setTransform', args }); },
    fillRect(...args: unknown[]) { calls.push({ method: 'fillRect', args, color: this.fillStyle }); },
    strokeRect(...args: unknown[]) { calls.push({ method: 'strokeRect', args, color: this.strokeStyle }); },
    save() {}, restore() {}, translate() {}, rotate() {}, beginPath() {},
    rect(...args: unknown[]) { calls.push({ method: 'rect', args }); },
    ellipse(...args: unknown[]) { calls.push({ method: 'ellipse', args }); },
    moveTo(...args: unknown[]) { calls.push({ method: 'moveTo', args }); },
    lineTo(...args: unknown[]) { calls.push({ method: 'lineTo', args }); },
    closePath(...args: unknown[]) { calls.push({ method: 'closePath', args }); },
    fill(...args: unknown[]) { calls.push({ method: 'fill', args, color: this.fillStyle }); },
    stroke() {},
    fillText(...args: unknown[]) { calls.push({ method: 'fillText', args, color: this.fillStyle }); },
    strokeText() {},
    arc(...args: unknown[]) { calls.push({ method: 'arc', args }); },
  };
  const canvas = {
    width: 0, height: 0,
    getContext: () => context,
  } as unknown as HTMLCanvasElement;
  return { canvas, calls };
}

function view(parts?: ViewState['actors'][number]['parts']): ViewState {
  return {
    arena: { w: 18, h: 12 }, focus: { x: 0, y: 0 }, timeMs: 0,
    actors: [
      { id: 'legacy', kind: 'dummy', x: -3, y: 0, half: 0.5, color: 0xef4444, alive: true, name: 'DUMMY 1', hp: 40, maxHp: 60, ai: 'basic', base: 'dummy' },
      {
        id: 'assembled', kind: 'dummy', x: 3, y: 0, half: 0.7, color: 0xef4444, alive: true,
        name: 'SENTINEL', hp: 80, maxHp: 80, ai: 'basic', base: 'trial_guard_sentinel',
        ...(parts ? { parts } : {}),
      },
    ],
    zones: [], walls: [],
    hud: { title: 'test', lines: [], msg: '' },
  };
}

test('Canvas2D: assembly parts keep thin HP bars without text or a large plate', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { devicePixelRatio: 1, innerWidth: 800, innerHeight: 600 },
  });
  try {
    const { canvas, calls } = fakeCanvas();
    const renderer = createRenderer2D(canvas);
    renderer.render(view([
      { id: 'box', shape: 'box', offset: { x: 0, y: 0, z: 0.5 }, size: { x: 1, y: 1, z: 1 }, color: 0x22d3ee },
      { id: 'sphere', shape: 'sphere', offset: { x: 0, y: 0, z: 1 }, size: { x: 0.5, y: 0.5, z: 0.5 }, color: 0x94a3b8 },
      { id: 'cylinder', shape: 'cylinder', offset: { x: 1, y: 0, z: 0.5 }, size: { x: 0.5, y: 0.5, z: 1 }, color: 0x475569 },
      { id: 'cone', shape: 'cone', offset: { x: -1, y: 0, z: 1 }, size: { x: 0.5, y: 0.5, z: 0.5 }, color: 0xf59e0b },
    ]));
    assert.equal(calls.filter((call) => call.method === 'rect').length, 1);
    assert.equal(calls.filter((call) => call.method === 'ellipse').length, 2);
    assert.equal(calls.filter((call) => call.method === 'closePath').length, 1);
    assert.ok(calls.some((call) => call.method === 'fill' && call.color === '#22d3ee'));
    assert.ok(calls.some((call) => call.method === 'fill' && call.color === '#f59e0b'));
    // Presentation accents: two live enemy target rings and the floor grid.
    assert.equal(calls.filter((call) => call.method === 'arc').length, 2);
    assert.ok(calls.some((call) => call.method === 'moveTo'));
    // Only the damaged actor gets a thin bar; full-HP assembled enemy is hidden.
    assert.deepEqual(calls.filter((call) => call.method === 'fillText').map((call) => call.args[0]), []);
    assert.equal(calls.filter((call) => call.method === 'fillRect' && call.color === 'rgba(2, 6, 23, 0.78)').length, 1);
    assert.equal(calls.filter((call) => call.method === 'fillRect' && call.color === '#22c55e').length, 1);
    assert.ok(!calls.some((call) => call.method === 'fillRect' && call.color === 'rgba(2, 6, 23, 0.88)'));
    assert.ok(!calls.some((call) => call.method === 'strokeRect' && call.color === 'rgba(148, 163, 184, 0.55)'));
    // The legacy actor still uses fillRect rather than an assembly primitive.
    assert.ok(calls.some((call) => call.method === 'fillRect' && call.color === '#ef4444'));
    renderer.dispose();
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
});

test('Canvas2D: only eligible living damaged actors receive HP bars', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { devicePixelRatio: 1, innerWidth: 800, innerHeight: 600 },
  });
  try {
    const { canvas, calls } = fakeCanvas();
    const renderer = createRenderer2D(canvas);
    const base = view().actors[0];
    const statusView: ViewState = {
      ...view(),
      actors: [
        { ...base, id: 'live', name: 'LIVE', hp: 30, maxHp: 60 },
        { ...base, id: 'dead', alive: false, name: 'DEAD', hp: 0, maxHp: 60 },
        { ...base, id: 'minion', kind: 'minion', name: 'MINION', hp: 75, maxHp: 75 },
        { ...base, id: 'player', kind: 'player', name: 'PLAYER', hp: 100, maxHp: 100 },
        { ...base, id: 'no-meta', name: undefined, hp: undefined, maxHp: undefined, ai: undefined, base: undefined },
      ],
    };
    renderer.render(statusView);
    assert.deepEqual(calls.filter((call) => call.method === 'fillText').map((call) => call.args[0]), []);
    assert.equal(calls.filter((call) => call.method === 'fillRect' && call.color === 'rgba(2, 6, 23, 0.78)').length, 1);
    assert.equal(calls.filter((call) => call.method === 'fillRect' && call.color === '#fbbf24').length, 1);
    assert.ok(!calls.some((call) => call.method === 'fillRect' && call.color === 'rgba(2, 6, 23, 0.88)'));
    // Minions retain target rings, but not the ordinary-enemy HP bar.
    assert.equal(calls.filter((call) => call.method === 'arc').length, 3);
    assert.ok(!calls.some((call) => call.method === 'fillRect' && call.color === '#475569'), 'dead enemies are not painted gray');
    renderer.dispose();
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
});

test('Canvas2D: missing parts retain the legacy square rendering', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { devicePixelRatio: 1, innerWidth: 800, innerHeight: 600 },
  });
  try {
    const { canvas, calls } = fakeCanvas();
    const renderer = createRenderer2D(canvas);
    renderer.render(view());
    assert.equal(calls.filter((call) => call.method === 'rect').length, 0);
    assert.equal(calls.filter((call) => call.method === 'ellipse').length, 0);
    assert.ok(calls.some((call) => call.method === 'fillRect' && call.color === '#ef4444'));
    assert.ok(calls.some((call) => call.method === 'strokeRect' && call.color === 'rgba(255,255,255,0.65)'));
    renderer.dispose();
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
});

test('Canvas2D: crowded actors keep thin HP bars anchored without text', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { devicePixelRatio: 1, innerWidth: 800, innerHeight: 600 },
  });
  try {
    const { canvas, calls } = fakeCanvas();
    const renderer = createRenderer2D(canvas);
    const base = view().actors[0];
    renderer.render({
      ...view(),
      actors: [
        { ...base, id: 'first', name: 'FIRST', x: -3, y: 0 },
        { ...base, id: 'second', name: 'SECOND', x: -3, y: 0 },
      ],
    });

    const actorSquares = calls.filter((call) => call.method === 'fillRect' && call.color === '#ef4444');
    assert.equal(actorSquares.length, 2);
    assert.equal(calls.filter((call) => call.method === 'fillText').length, 0);
    const hpBars = calls.filter((call) => call.method === 'fillRect' && call.color === 'rgba(2, 6, 23, 0.78)');
    assert.equal(hpBars.length, 2);
    const [actorX, , actorW] = actorSquares[0].args as number[];
    const actorCenterX = actorX + actorW / 2;
    const actorTop = Math.min(...actorSquares.map((call) => (call.args as number[])[1]));
    for (const call of hpBars) {
      const [x, y, width, height] = call.args as number[];
      assert.ok(Math.abs(x + width / 2 - actorCenterX) < 1e-6);
      assert.ok(y + height < actorTop, 'HP bars stay above the models');
    }
    assert.ok(!calls.some((call) => call.method === 'fillRect' && call.color === 'rgba(2, 6, 23, 0.88)'));
    renderer.dispose();
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
});
