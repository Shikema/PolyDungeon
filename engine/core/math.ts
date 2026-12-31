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

/**
 * Continuous collision helpers used by projectile simulation. They return the
 * normalized entry time on the segment (0 = already touching, 1 = segment end),
 * or null when there is no hit. No fixed-step endpoint sampling is involved.
 */
function sweptCircleCircleAt(
  from: Vec2,
  to: Vec2,
  radius: number,
  centerX: number,
  centerY: number,
  targetRadius = 0,
): number | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const fx = from.x - centerX;
  const fy = from.y - centerY;
  const combined = Math.max(0, radius + targetRadius);
  const c = fx * fx + fy * fy - combined * combined;
  if (c <= 1e-12) return 0;
  const a = dx * dx + dy * dy;
  if (a <= 1e-12) return null;
  const b = 2 * (fx * dx + fy * dy);
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return null;
  const root = Math.sqrt(Math.max(0, discriminant));
  const denominator = 2 * a;
  const first = (-b - root) / denominator;
  const second = (-b + root) / denominator;
  const epsilon = 1e-10;
  if (first >= -epsilon && first <= 1 + epsilon) return clamp(first, 0, 1);
  if (second >= -epsilon && second <= 1 + epsilon) return clamp(second, 0, 1);
  return null;
}

export function sweptCircleCircle(
  from: Vec2,
  to: Vec2,
  radius: number,
  center: Vec2,
  targetRadius = 0,
): number | null {
  return sweptCircleCircleAt(from, to, radius, center.x, center.y, targetRadius);
}

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Liang–Barsky entry into an axis-aligned rectangle, including a starting overlap. */
function segmentRectEntry(
  from: Vec2,
  to: Vec2,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): number | null {
  let enter = 0;
  let exit = 1;
  // Two scalar iterations avoid allocating an axes tuple array on every shot.
  for (let axis = 0; axis < 2; axis += 1) {
    const start = axis === 0 ? from.x : from.y;
    const delta = axis === 0 ? to.x - from.x : to.y - from.y;
    const min = axis === 0 ? minX : minY;
    const max = axis === 0 ? maxX : maxY;
    if (Math.abs(delta) <= 1e-12) {
      if (start < min || start > max) return null;
      continue;
    }
    let near = (min - start) / delta;
    let far = (max - start) / delta;
    if (near > far) {
      const swap = near;
      near = far;
      far = swap;
    }
    enter = Math.max(enter, near);
    exit = Math.min(exit, far);
    if (enter > exit + 1e-10) return null;
  }
  return enter >= -1e-10 && enter <= 1 + 1e-10 ? clamp(enter, 0, 1) : null;
}

function earlierHit(best: number | null, candidate: number | null): number | null {
  return candidate !== null && (best === null || candidate < best) ? candidate : best;
}

/**
 * Exact swept circle versus an AABB. The Minkowski sum is decomposed into two
 * central rectangles plus four rounded corners. This avoids the common false
 * positives produced by merely inflating the rectangle at its corners.
 */
export function sweptCircleAabb(from: Vec2, to: Vec2, radius: number, rect: Rect): number | null {
  const r = Math.max(0, radius);
  let best = segmentRectEntry(
    from, to,
    rect.minX - r, rect.minY,
    rect.maxX + r, rect.maxY,
  );
  best = earlierHit(best, segmentRectEntry(
    from, to,
    rect.minX, rect.minY - r,
    rect.maxX, rect.maxY + r,
  ));
  // Scalar corners avoid allocating four Vec2 objects for every obstacle query.
  best = earlierHit(best, sweptCircleCircleAt(from, to, r, rect.minX, rect.minY));
  best = earlierHit(best, sweptCircleCircleAt(from, to, r, rect.minX, rect.maxY));
  best = earlierHit(best, sweptCircleCircleAt(from, to, r, rect.maxX, rect.minY));
  best = earlierHit(best, sweptCircleCircleAt(from, to, r, rect.maxX, rect.maxY));
  return best;
}
