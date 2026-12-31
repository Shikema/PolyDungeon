// game/ground-zone-view.ts
// Presentation adapter for non-solid summon effects. Gameplay actors remain in the
// world for deterministic lifecycle/save data, but are not drawn as collision cubes.

import { isGroundEffectActor, type Actor } from '../engine/sim/actor.js';
import type { DefinitionSet } from '../engine/core/definitions.js';
import type { ViewZone } from './view-state.js';

/** Convert a ground-effect actor to its floor footprint, or null for a solid actor. */
export function groundZoneView(actor: Actor, defs: DefinitionSet): ViewZone | null {
  if (!isGroundEffectActor(actor)) return null;
  const behavior = defs.actors.tryGet(actor.defId)?.summonBehavior;
  const radius = behavior?.effectRange ?? actor.radius;
  let color: ViewZone['color'] = actor.kind === 'deployable' ? 'status-slow' : 'ideas';
  if (actor.defId === 'acid_pool' || actor.defId === 'lava_pool') color = 'status-burn';
  else if (behavior?.statusId === 'chilled') color = 'status-slow';
  else if (behavior?.statusId) color = 'status-burn';
  return {
    shape: { shape: 'circle', radius },
    offset: { x: actor.pos.x, y: actor.pos.y },
    color,
    radius,
    opacity: 0.22,
    outline: true,
  };
}
