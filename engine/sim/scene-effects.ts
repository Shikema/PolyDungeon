// engine/sim/scene-effects.ts
// Gameplay rules for zones in a SceneCatalog. This module is DOM-free and routes every
// status/damage effect through the existing combat pipeline. Scene/world ownership stays
// in the game session; this module only evaluates active zones and their timers.

import type { World } from './world.js';
import type { Actor } from './actor.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { SceneZoneDef } from '../core/scene.js';
import { damageEvent, statusApplyEvent, statusRemoveEvent } from '../core/events.js';

export interface SceneZoneTick {
  world: World;
  player: Actor;
  pipeline: CombatPipeline;
  zones: readonly SceneZoneDef[];
  activeZoneIds: readonly string[];
  /** Mutable per-zone timers, index-aligned with zones. */
  timers: number[];
  /** Zones entered on this tick; skill pads use this instead of periodic timers. */
  enteredZoneIds?: readonly string[];
  dtMs: number;
  /** Session adapter grants/reacquires an owned skill; no UI action is involved. */
  acquireSkill?: (skillId: string) => void;
}

/**
 * Apply active zone effects once for a fixed step. A safe zone suppresses harmful
 * status/damage zones overlapping the player; it does not alter ordinary combat.
 */
export function tickSceneZoneEffects(tick: SceneZoneTick): void {
  const { world, player, pipeline, zones, activeZoneIds, enteredZoneIds, timers, dtMs, acquireSkill } = tick;
  const active = new Set(activeZoneIds);
  const entered = new Set(enteredZoneIds ?? []);
  const safe = zones.some((zone) => zone.kind === 'safe' && active.has(zone.id));

  zones.forEach((zone, index) => {
    // Skill pads are entry triggers, not periodic status/damage zones. The scene
    // runtime's entered set remains correct across scene transitions and JSON restores.
    if (zone.kind === 'skill') {
      if (active.has(zone.id) && entered.has(zone.id) && zone.skillId) {
        acquireSkill?.(zone.skillId);
      }
      return;
    }

    timers[index] = Math.max(0, (timers[index] ?? 0) - dtMs);
    if (!active.has(zone.id)) {
      // Re-entering a zone starts with an immediate effect.
      timers[index] = 0;
      return;
    }
    if (safe && (zone.kind === 'status' || zone.kind === 'damage')) return;
    if (timers[index] > 0) return;

    if (zone.kind === 'status' && zone.statusId) {
      // Zone opposition is explicit: remove first, then apply through the same
      // preview → apply pipeline. Generic status application has no such side effect.
      for (const statusId of zone.removesStatusIds ?? []) {
        pipeline.resolveEvent(
          world,
          statusRemoveEvent({ sourceId: zone.id, targetId: player.id, statusId }),
        );
      }
      pipeline.resolveEvent(
        world,
        statusApplyEvent({ sourceId: zone.id, targetId: player.id, statusId: zone.statusId, abilityId: zone.id }),
      );
    } else if (zone.kind === 'damage' && zone.damage) {
      const damage = zone.damage;
      pipeline.resolveEvent(
        world,
        damageEvent({
          sourceId: zone.id,
          targetId: player.id,
          damageType: damage.damageType,
          element: damage.element,
          amount: damage.amount,
          abilityId: zone.id,
        }),
      );
    }
    timers[index] = zone.applyEveryMs ?? 700;
  });
}
