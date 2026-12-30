// engine/adapters/input-touch.ts
// Touch input adapter — a virtual stick on the left and one active DODGE button at
// the bottom-right. Attack is automatic (see game/field.ts auto-attack). DOM adapter,
// lives outside the pure core: raw pointer events → InputCommand. No combat formulas.

import type { InputCommand } from '../sim/input.js';

export interface TouchControlsOptions {
  actorId: string;
}

export interface TouchControls {
  /** True when touch input is available and the controls are live. */
  readonly enabled: boolean;
  /** Current movement command from the virtual stick. */
  currentCommand(): InputCommand;
  /** Fires when the screen is tapped outside the stick zone (used for restart). */
  onTap(cb: () => void): void;
  /** Fires from the bottom-right DODGE button; movement direction comes from the stick. */
  onDodge(cb: () => void): void;
  destroy(): void;
}

const STICK_RADIUS = 48; // px — max knob travel

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return 'ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
}

export function createTouchControls(opts: TouchControlsOptions): TouchControls {
  const actorId = opts.actorId;
  let stickPointer = -1;
  let baseX = 0;
  let baseY = 0;
  let vx = 0;
  let vy = 0;
  const tapHandlers: Array<() => void> = [];
  const dodgeHandlers: Array<() => void> = [];

  const hasDom = typeof document !== 'undefined' && typeof window !== 'undefined';
  if (!hasDom || !isTouchDevice()) {
    return {
      enabled: false,
      currentCommand: () => ({ actorId, moveX: 0, moveY: 0 }),
      onTap: (cb) => tapHandlers.push(cb),
      onDodge: (cb) => dodgeHandlers.push(cb),
      destroy: () => {},
    };
  }

  const mk = (css: Partial<CSSStyleDeclaration>): HTMLDivElement => {
    const el = document.createElement('div');
    Object.assign(el.style, css);
    document.body.appendChild(el);
    return el;
  };

  const base = mk({
    position: 'fixed',
    width: '120px',
    height: '120px',
    borderRadius: '50%',
    border: '2px solid rgba(255,255,255,0.28)',
    background: 'rgba(255,255,255,0.06)',
    pointerEvents: 'none',
    display: 'none',
    zIndex: '30',
    transform: 'translate(-50%,-50%)',
  });
  const knob = mk({
    position: 'fixed',
    width: '52px',
    height: '52px',
    borderRadius: '50%',
    background: 'rgba(147,197,253,0.8)',
    pointerEvents: 'none',
    display: 'none',
    zIndex: '31',
    transform: 'translate(-50%,-50%)',
    boxShadow: '0 0 12px rgba(59,130,246,0.8)',
  });

  const dodgeButton = document.createElement('button');
  dodgeButton.type = 'button';
  dodgeButton.textContent = 'DODGE';
  dodgeButton.setAttribute('aria-label', 'Dodge');
  Object.assign(dodgeButton.style, {
    position: 'fixed',
    right: '24px',
    bottom: '24px',
    width: '64px',
    height: '64px',
    borderRadius: '50%',
    border: '2px solid rgba(255,255,255,0.42)',
    background: 'rgba(59,130,246,0.82)',
    color: '#fff',
    font: '700 12px system-ui, sans-serif',
    pointerEvents: 'auto',
    touchAction: 'none',
    userSelect: 'none',
    zIndex: '32',
  } satisfies Partial<CSSStyleDeclaration>);
  document.body.appendChild(dodgeButton);
  const onDodgeDown = (e: PointerEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    for (const cb of dodgeHandlers) cb();
  };
  dodgeButton.addEventListener('pointerdown', onDodgeDown);

  const onDown = (e: PointerEvent): void => {
    // Restart taps come from the overlay button; ignore taps there.
    const t = e.target as HTMLElement | null;
    if (t && t.id === 'overlay') return;
    if (stickPointer !== -1) return; // one stick pointer at a time
    // Stick zone: left 55% of the screen, below the top 25%.
    if (e.clientX > window.innerWidth * 0.55 || e.clientY < window.innerHeight * 0.25) return;
    stickPointer = e.pointerId;
    baseX = e.clientX;
    baseY = e.clientY;
    base.style.left = `${baseX}px`;
    base.style.top = `${baseY}px`;
    base.style.display = 'block';
    knob.style.left = `${baseX}px`;
    knob.style.top = `${baseY}px`;
    knob.style.display = 'block';
    vx = 0;
    vy = 0;
  };
  const onMove = (e: PointerEvent): void => {
    if (e.pointerId !== stickPointer) return;
    let dx = e.clientX - baseX;
    let dy = e.clientY - baseY;
    const len = Math.hypot(dx, dy);
    if (len > STICK_RADIUS) {
      dx = (dx / len) * STICK_RADIUS;
      dy = (dy / len) * STICK_RADIUS;
    }
    vx = dx / STICK_RADIUS;
    vy = dy / STICK_RADIUS;
    knob.style.left = `${baseX + dx}px`;
    knob.style.top = `${baseY + dy}px`;
  };
  const onUp = (e: PointerEvent): void => {
    if (e.pointerId !== stickPointer) return;
    const wasTap = Math.hypot(e.clientX - baseX, e.clientY - baseY) < 6;
    stickPointer = -1;
    vx = 0;
    vy = 0;
    base.style.display = 'none';
    knob.style.display = 'none';
    if (wasTap) for (const cb of tapHandlers) cb();
  };

  window.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);

  return {
    enabled: true,
    currentCommand: () => ({ actorId, moveX: vx, moveY: vy }),
    onTap: (cb) => tapHandlers.push(cb),
    onDodge: (cb) => dodgeHandlers.push(cb),
    destroy(): void {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dodgeButton.removeEventListener('pointerdown', onDodgeDown);
      base.remove();
      knob.remove();
      dodgeButton.remove();
    },
  };
}
