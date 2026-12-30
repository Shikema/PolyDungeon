// engine/core/math.ts
// Pure math helpers. No DOM, no engine state.

export interface Vec2 {
  x: number;
  y: number;
}

export const vec = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const norm = (a: Vec2): Vec2 => {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l };
};

export const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export interface Circle {
  pos: Vec2;
  r: number;
}

export interface AABB {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const circleHit = (a: Circle, b: Circle): boolean => dist(a.pos, b.pos) <= a.r + b.r;
export const pointInCircle = (p: Vec2, c: Circle): boolean => dist(p, c.pos) <= c.r;
export const pointInAABB = (p: Vec2, b: AABB): boolean =>
  p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

/** True if two circles' danger areas overlap (used for danger vs safe-segment checks). */
export const circlesOverlap = (a: Circle, b: Circle): boolean => dist(a.pos, b.pos) < a.r + b.r;
