// engine/sim/summons.ts
// Summons: minions, deployables and hazards — spawned by boss pattern beats (or
// directly through the spawn events), ticked deterministically, and resolved through
// the SAME combat-event pipeline as everything else.
//
//  - minions   : walk toward the first living player-team actor and melee it on a
//                cooldown (damage event; the ability carries the damage type).
//  - hazards   : armed at spawn, then pulse damage in their radius on a period for
//                their lifespan (damage event).
//  - deployables: pulsing support objects — apply a status to player-team actors in
//                range every pulse, expire after their lifespan.
//
// All three keep their lifecycle data on the ACTOR DEF (`summonBehavior`), so any
// eligible actor def (enemy/minion/deployable/hazard) is plain content data.

import type { World } from './world.js';
import { allocateSpawnId, getActor } from './world.js';
import type { Actor } from './actor.js';
import { createActor, isAlive } from './actor.js';
import type { DefinitionSet, SummonSpec, SummonBehavior, ActorDef } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import { damageEvent, statusApplyEvent } from '../core/events.js';
import { applyKnockback } from './pulls.js';
import { dist } from '../core/math.js';
import { speedMultiplier } from '../core/status.js';
import { navigationPoint, resolveMove } from './collision.js';

export type SummonKind = 'minion' | 'deployable' | 'hazard';

/** Runtime bookkeeping for a summoned actor (stored in world.summons). */
export interface SummonInstance {
  id: string;
  /** Actor definition id ('spike_trap', 'lava_pool', ...) — view coloring. */
  defId: string;
  kind: SummonKind;
  ownerId: string;
  /** Spawn time (world.timeMs). Hazard arm time = spawn + armMs. */
  spawnedAtMs: number;
  /** Next pulse / melee timestamp (world.timeMs). */
  nextPulseAtMs: number;
  /** Lifetime end (world.timeMs), null = until the owner/fight ends. */
  expiresAtMs: number | null;
  /** Hazard: pulse counter (also drives deterministic tick attribution). */
  pulses: number;
}

/** Summon registry: world-scoped, deterministic (ids from allocateSpawnId). */
export interface SummonRegistry {
  byId: Map<string, SummonInstance>;
}

declare module './world.js' {
  interface World {
    /** Live summon bookkeeping (minions/deployables/hazards). Optional for old worlds. */
    summons?: SummonRegistry;
  }
}

export function ensureSummonRegistry(world: World): SummonRegistry {
  if (!world.summons) world.summons = { byId: new Map() };
  return world.summons;
}

/** Behavior folded from the actor def (all optional with documented defaults). */
export function summonBehaviorOf(def: ActorDef): Required<Pick<SummonBehavior, 'effectRange'>> & SummonBehavior {
  const sb = def.summonBehavior ?? {};
  return {
    effectRange: sb.effectRange ?? def.radius,
    ...sb,
  };
}

// ---------------------------------------------------------------------------
// Spawning
// ---------------------------------------------------------------------------

/**
 * Spawn all actors described by a beat's `summon` specs around `origin`.
 * Uses the pipeline spawn events (minionSpawn / deployablePlace / hazardArm) so the
 * spawn is a recorded combat result and shares the single event path.
 * Returns the spawned actor ids.
 */
export function spawnSummons(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  origin: { x: number; y: number },
  ownerId: string,
  specs: readonly SummonSpec[],
  aimDeg = 0,
): string[] {
  const ids: string[] = [];
  for (const spec of specs) {
    const def = defs.actors.tryGet(spec.defId);
    if (!def) continue;
    const kind: SummonKind =
      def.kind === 'minion' ? 'minion' : def.kind === 'deployable' ? 'deployable' : 'hazard';
    const radius = spec.radius ?? 5;
    const jitter = spec.jitter ?? 1.5;
    const baseAngle = world.rng.range(0, Math.PI * 2);
    for (let i = 0; i < spec.count; i++) {
      let pos: { x: number; y: number };
      if (spec.offsets && spec.offsets.length > 0) {
        // Explicit offsets (e.g. a lava ring): exact, relative to the origin.
        const off = spec.offsets[i % spec.offsets.length];
        pos = { x: origin.x + off.x, y: origin.y + off.y };
      } else if (spec.placement === 'forward') {
        // Along the attack aim (aimed-lane hazards such as charge spikes).
        const a = (aimDeg * Math.PI) / 180 + world.rng.range(-0.12, 0.12);
        const r = radius + world.rng.range(-jitter, jitter);
        pos = { x: origin.x + Math.cos(a) * r, y: origin.y + Math.sin(a) * r };
      } else {
        const a =
          spec.placement === 'random'
            ? world.rng.range(0, Math.PI * 2)
            : baseAngle + (i / spec.count) * Math.PI * 2 + world.rng.range(-0.35, 0.35);
        const r = radius + world.rng.range(-jitter, jitter);
        pos = { x: origin.x + Math.cos(a) * r, y: origin.y + Math.sin(a) * r };
      }
      // Route through the spawn events (the single combat-event path).
      const res =
        kind === 'minion'
          ? pipeline.resolveEvent(world, { kind: 'minionSpawn', sourceId: ownerId, minionDefId: spec.defId, pos })
          : kind === 'deployable'
            ? pipeline.resolveEvent(world, { kind: 'deployablePlace', sourceId: ownerId, deployableDefId: spec.defId, pos })
            : pipeline.resolveEvent(world, { kind: 'hazardArm', sourceId: ownerId, hazardDefId: spec.defId, pos });
      if (res.kind !== 'spawn') continue;

      // Materialize the actor (apply() only reserves the id/index — spawning actors is
      // this module's job at the content step).
      if (!world.actors.has(res.spawnedId)) {
        const actor = createActor({ id: res.spawnedId, def, pos: res.pos });
        world.actors.set(actor.id, actor);
        const reg = ensureSummonRegistry(world);
        const b = summonBehaviorOf(def);
        const now = world.timeMs;
        const inst: SummonInstance = {
          id: actor.id,
          defId: spec.defId,
          kind,
          ownerId,
          spawnedAtMs: now,
          nextPulseAtMs: now + (kind === 'hazard' ? b.armMs ?? 600 : b.pulseMs ?? 800),
          expiresAtMs:
            b.lifespanMs !== undefined
              ? now + (kind === 'hazard' ? (b.armMs ?? 600) : 0) + b.lifespanMs
              : null,
          pulses: 0,
        };
        reg.byId.set(actor.id, inst);
      }
      ids.push(res.spawnedId);
    }
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Tick — movement (minions) and pulses (hazards/deployables), deterministic
// ---------------------------------------------------------------------------

function firstLivingPlayer(world: World): Actor | null {
  for (const actor of world.actors.values()) {
    if (actor.alive && actor.team === 'player') return actor;
  }
  return null;
}

/**
 * Advance all summons by `dtMs`. Order per tick: expire → minion movement → pulses.
 * Every damage/status application goes through the pipeline (single event path).
 */
export function tickSummons(world: World, defs: DefinitionSet, pipeline: CombatPipeline, dtMs: number): void {
  const reg = world.summons;
  if (!reg || reg.byId.size === 0) return;
  const now = world.timeMs;

  for (const inst of [...reg.byId.values()]) {
    const actor = world.actors.get(inst.id);
    if (!actor) {
      reg.byId.delete(inst.id);
      continue;
    }
    // Owner gone / dead → the summon dies with the fight (boss leash, victory, death).
    const owner = world.actors.get(inst.ownerId);
    if (!owner || !isAlive(owner)) {
      killSummon(world, reg, inst);
      continue;
    }
    if (!isAlive(actor)) {
      reg.byId.delete(inst.id);
      continue;
    }
    // Lifespan expiry.
    if (inst.expiresAtMs !== null && now >= inst.expiresAtMs) {
      killSummon(world, reg, inst);
      continue;
    }
    const def = defs.actors.tryGet(actor.defId);
    if (!def) {
      killSummon(world, reg, inst);
      continue;
    }
    const b = summonBehaviorOf(def);

    if (inst.kind === 'minion') {
      const target = firstLivingPlayer(world);
      if (!target) continue;
      const reach = actor.radius + target.radius + (b.effectRange ?? actor.radius);
      const d = dist(actor.pos, target.pos);
      if (d > reach && actor.speed > 0) {
        // Walk toward the target at the actor's effective speed (statuses respected).
        // The heading comes from obstacle-aware navigation (round a blocking wall's
        // corner instead of cutting through it) and the step itself is resolved
        // against obstacles/bounds/other actors — exactly like player movement.
        const eff = actor.speed * speedMultiplier(actor);
        const nav = navigationPoint(world.obstacles, world.bounds, actor.pos, target.pos, actor.radius);
        const navIsTarget = dist(nav, target.pos) < 1e-9;
        const hd = dist(actor.pos, nav);
        if (hd > 1e-9) {
          const step = navIsTarget ? Math.min(d - reach + 1e-6, (eff * dtMs) / 1000) : Math.min(hd, (eff * dtMs) / 1000);
          const ux = (nav.x - actor.pos.x) / hd;
          const uy = (nav.y - actor.pos.y) / hd;
          actor.facing = { x: ux, y: uy };
          actor.vel.x = ux * eff;
          actor.vel.y = uy * eff;
          actor.pos = resolveMove(world, actor, { x: actor.pos.x + ux * step, y: actor.pos.y + uy * step });
        }
      }
      if (d <= reach && now >= inst.nextPulseAtMs && b.abilityId) {
        const ability = defs.abilities.tryGet(b.abilityId);
        if (ability) {
          pipeline.resolveEvent(
            world,
            damageEvent({
              sourceId: actor.id,
              targetId: target.id,
              damageType: ability.damageType,
              element: ability.element,
              amount: ability.baseAmount,
              abilityId: ability.id,
            }),
          );
        }
        inst.nextPulseAtMs = now + (b.attackEveryMs ?? b.pulseMs ?? 800);
        inst.pulses += 1;
      }
      continue;
    }

    // Hazard / deployable: periodic pulses in range.
    if (now >= inst.nextPulseAtMs) {
      const range = b.effectRange ?? actor.radius;
      for (const target of world.actors.values()) {
        if (!target.alive || target.team !== 'player') continue;
        if (dist(actor.pos, target.pos) > range + target.radius) continue;
        if (b.abilityId) {
          const ability = defs.abilities.tryGet(b.abilityId);
          if (ability) {
            pipeline.resolveEvent(
              world,
              damageEvent({
                sourceId: actor.id,
                targetId: target.id,
                damageType: ability.damageType,
                element: ability.element,
                amount: ability.baseAmount,
                abilityId: ability.id,
              }),
            );
          }
        }
        if (b.statusId) {
          pipeline.resolveEvent(
            world,
            statusApplyEvent({ sourceId: actor.id, targetId: target.id, statusId: b.statusId, abilityId: b.abilityId }),
          );
        }
        if (b.knockback) {
          applyKnockback(world, {
            sourceId: actor.id,
            targetId: target.id,
            distance: b.knockback.distance,
            durationMs: b.knockback.durationMs,
          });
        }
      }
      inst.pulses += 1;
      inst.nextPulseAtMs = now + (b.pulseMs ?? 800);
    }
  }
}

/** Remove a summon (and its bookkeeping). The actor is deleted from the world. */
function killSummon(world: World, reg: SummonRegistry, inst: SummonInstance): void {
  reg.byId.delete(inst.id);
  const actor = world.actors.get(inst.id);
  if (actor) actor.alive = false;
  world.actors.delete(inst.id);
}

/** Kill every summon of an owner (used on leash reset / victory). */
export function clearSummons(world: World, ownerId?: string): void {
  const reg = world.summons;
  if (!reg) return;
  for (const inst of [...reg.byId.values()]) {
    if (ownerId !== undefined && inst.ownerId !== ownerId) continue;
    killSummon(world, reg, inst);
  }
}
