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
