// Fixed-step driver for the debug stress room. It uses the canonical ability and
// projectile pipelines; it does not create a parallel damage or projectile system.

import { abilityCooldownRemaining, requestAutoCast } from '../engine/sim/abilities.js';
import { isAlive } from '../engine/sim/actor.js';
import type { MapSession } from './map-session.js';
import { STRESS_ABILITY_ID } from './content/stress.js';

/**
 * Request due stress shots after the ordinary map step. Ability cooldowns are the
 * authoritative cadence state, so save/load and fixed-step timing remain canonical.
 * New shots are ticked by the following fixed step, just like other ability shots.
 */
export function tickStressRoom(session: MapSession): void {
  const stress = session.stress;
  if (!stress || session.activeArenaId || !isAlive(session.player)) return;
  const now = session.world.timeMs;
  for (const actorId of stress.actorIds) {
    const actor = session.world.actors.get(actorId);
    if (!actor || !isAlive(actor) || actor.team !== 'enemy') continue;
    if (actor.components.abilities?.cast) continue;
    if (abilityCooldownRemaining(actor, STRESS_ABILITY_ID, now) > 0) continue;
    const result = requestAutoCast(session.world, session.defs, session.pipe, actor.id, {
      abilityId: STRESS_ABILITY_ID,
      targetId: session.player.id,
    });
    if (result.accepted && result.projectile) {
      stress.shotsFired += 1;
      stress.lastShotAtMs = now;
    } else {
      stress.rejectedShots += 1;
    }
  }
}
