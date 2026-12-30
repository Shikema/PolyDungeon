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
    stroke() {}, fillText() {}, strokeText() {}, arc(...args: unknown[]) { calls.push({ method: 'arc', args }); },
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
      { id: 'legacy', kind: 'dummy', x: -3, y: 0, half: 0.5, color: 0xef4444, alive: true },
      {
        id: 'assembled', kind: 'dummy', x: 3, y: 0, half: 0.7, color: 0xef4444, alive: true,
        ...(parts ? { parts } : {}),
      },
    ],
    zones: [], walls: [],
    hud: { title: 'test', lines: [], msg: '' },
  };
}

test('Canvas2D: assembly parts use box, ellipse, and cone primitives', () => {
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
    // The legacy actor still uses fillRect rather than an assembly primitive.
    assert.ok(calls.some((call) => call.method === 'fillRect' && call.color === '#ef4444'));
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
