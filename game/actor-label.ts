// game/actor-label.ts
// Presentation-only display names for actor nameplates. Gameplay definitions remain
// unchanged; this module only translates stable actor IDs/definition IDs for the view.

export interface ActorLabelSource {
  id: string;
  defId: string;
  kind: string;
}

export interface ActorStatusMetadata {
  name: string;
  hp: number;
  maxHp: number;
}

/** Textual HP is shared by HUD and renderer nameplates; no graphical bar is needed. */
export function formatHp(hp: number, maxHp: number): string {
  // Ceil the current value so a living actor with fractional HP never displays 0.
  return `${Math.max(0, Math.ceil(hp))} / ${Math.max(0, Math.ceil(maxHp))}`;
}

const DISPLAY_NAMES: Record<string, string> = {
  training_dummy: 'DUMMY',
  trial_guard: 'SENTINEL',
  trial_quadruped: 'QUADRUPED',
  trial_biped: 'BIPED',
};

// These two skeleton examples have distinct silhouettes, so a placement number would
// be less useful than their category name.
const UNINDEXED_DEFINITIONS = new Set(['trial_quadruped', 'trial_biped']);

export function actorDisplayName(actor: ActorLabelSource): string {
  if (actor.kind === 'boss') return 'BOSS';
  if (actor.kind === 'elite') return 'ELITE';
  if (actor.kind === 'player') return 'PLAYER';
  const base = DISPLAY_NAMES[actor.defId]
    ?? (actor.defId.replace(/^world_/, '').replace(/^field_/, '').replace(/_/g, ' ').toUpperCase() || actor.id);
  const indexed = actor.id.match(/_(\d+)$/);
  if (indexed && !UNINDEXED_DEFINITIONS.has(actor.defId)) {
    return `${base} ${Number(indexed[1]) + 1}`;
  }
  return base;
}

/**
 * Only ordinary enemies, elites and bosses receive the requested status plates. Player,
 * minion, hazard and deployable view actors keep their existing presentation.
 */
export function actorStatusMetadata(
  actor: ActorLabelSource & { hp: number; maxHp: number },
): ActorStatusMetadata | undefined {
  if (actor.kind !== 'enemy' && actor.kind !== 'dummy' && actor.kind !== 'elite' && actor.kind !== 'boss') return undefined;
  return { name: actorDisplayName(actor), hp: actor.hp, maxHp: actor.maxHp };
}

/** A rectangle in CSS-screen coordinates, used only to keep status plates legible. */
export interface ScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Optional collision weight for important scene instructions. */
  weight?: number;
}

export interface ScreenPlateAnchor {
  id: string;
  x: number;
  y: number;
  radius: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function overlapArea(a: ScreenRect, b: ScreenRect, padding = 0): number {
  const width = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + padding * 2);
  const height = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + padding * 2);
  return width * height;
}

/**
 * Place actor plates near their anchors without covering map labels or one another.
 * This is deliberately presentation-only: it has no access to simulation state.
 */
export function layoutScreenPlates(
  anchors: ScreenPlateAnchor[],
  obstacles: ScreenRect[],
  viewport: { width: number; height: number },
  bounds: ScreenRect = { x: 0, y: 0, w: viewport.width, h: viewport.height },
): Map<string, ScreenRect> {
  const margin = 6;
  const gap = 6;
  const placed: ScreenRect[] = [];
  const result = new Map<string, ScreenRect>();
  const sorted = [...anchors].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  const minX = Math.max(margin, bounds.x + margin);
  const minY = Math.max(margin, bounds.y + margin);
  const maxX = Math.min(viewport.width - margin, bounds.x + bounds.w - margin);
  const maxY = Math.min(viewport.height - margin, bounds.y + bounds.h - margin);

  for (const anchor of sorted) {
    const width = Math.max(24, Math.min(anchor.width, Math.max(24, maxX - minX)));
    const height = Math.max(16, Math.min(anchor.height, Math.max(16, maxY - minY)));
    const rowStep = height + gap;
    const candidates: ScreenRect[] = [];
    const addCandidate = (x: number, y: number): void => {
      candidates.push({
        x: clamp(x - width / 2, minX, Math.max(minX, maxX - width)),
        y: clamp(y - height / 2, minY, Math.max(minY, maxY - height)),
        w: width,
        h: height,
      });
    };

    // Try the nearest above/below positions first, then successively farther rows.
    const xOffsets = [0];
    for (let column = 1; column <= 3; column++) {
      xOffsets.push(-column * (width + gap), column * (width + gap));
    }
    for (let row = 0; row < 8; row++) {
      const direction = row % 2 === 0 ? -1 : 1;
      const distance = anchor.radius + height / 2 + gap + Math.floor(row / 2) * rowStep;
      const y = anchor.y + direction * distance;
      for (const xOffset of xOffsets) addCandidate(anchor.x + xOffset, y);
    }

    // A bounded viewport grid is a fallback for dense scenes where every nearby row
    // is occupied. It also guarantees a deterministic result for large actor counts.
    for (let y = minY + height / 2; y <= maxY - height / 2; y += rowStep) {
      for (let x = minX + width / 2; x <= maxX - width / 2; x += width + gap) {
        addCandidate(x, y);
      }
    }

    let best: ScreenRect | undefined;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      let labelOverlap = 0;
      for (const obstacle of obstacles) {
        labelOverlap += overlapArea(candidate, obstacle, 2) * (obstacle.weight ?? 1);
      }
      let plateOverlap = 0;
      for (const other of placed) plateOverlap += overlapArea(candidate, other, 2);
      const centerX = candidate.x + candidate.w / 2;
      const centerY = candidate.y + candidate.h / 2;
      const distance = Math.hypot(centerX - anchor.x, centerY - anchor.y);
      // Map labels may be partly covered by an opaque plate, but plates must not
      // cover one another. Distance keeps the result attached to the actor.
      const score = distance + labelOverlap * 0.2 + (plateOverlap > 0 ? 1000 + plateOverlap * 20 : 0);
      if (score < bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    if (best) {
      result.set(anchor.id, best);
      placed.push(best);
    }
  }
  return result;
}
