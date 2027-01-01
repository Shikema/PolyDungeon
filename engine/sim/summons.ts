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
import { addActor, allocateSpawnId, getActor } from './world.js';
import type { Actor } from './actor.js';
import { createActor, isAlive } from './actor.js';
import { faceActor } from './facing.js';
import type { DefinitionSet, SummonSpec, SummonBehavior, ActorDef } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import { damageEvent, statusApplyEvent, summonRemoveEvent, type SummonRemoveReason } from '../core/events.js';
import { applyKnockback } from './pulls.js';
import { dist } from '../core/math.js';
import { speedMultiplier } from '../core/status.js';
import { moveActor, navigationPoint, segmentBlocked } from './collision.js';
import { recordSighting, lastKnownPlayerPosition, DEFAULT_PERCEPTION_MEMORY_MS } from './perception.js';
import { ensureFlowField, flowDirectionAt } from './flowfield.js';
import type { MapRuntime } from './map.js';
import { isEnemyCombatKind } from '../core/types.js';
import { resolveStatusReactions } from './status-reactions.js';

export type SummonKind = 'minion' | 'deployable' | 'hazard';

/** Ground effects are finite unless content explicitly opts into infinite presence. */
export const DEFAULT_GROUND_EFFECT_LIFETIME_MS = 6000;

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
  /** Lifetime end (world.timeMs), null = explicit infinite presence or owner-scoped minion. */
  expiresAtMs: number | null;
  /** Persisted per-instance lifetime choice; absent only in old snapshots. */
  infiniteLifetime?: boolean;
  /** Ability/pattern that created this summon; used by explicit per-ability caps. */
  abilityId?: string;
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
// Spawning and explicit per-ability limits
// ---------------------------------------------------------------------------

export interface SpawnSummonsOptions {
  /** Stable ability/pattern identity stored on every newly created summon. */
  abilityId?: string;
  /** Optional per-owner active-summon cap. Absent means unlimited. */
  summonCap?: number;
}

/**
 * Count living summons created by one owner and one ability. Full encounter adds
 * carry the same marker when their HP-wave cap is explicitly authored. Dead,
 * expired and missing-actor records never consume a slot.
 */
export function activeSummonCount(
  world: World,
  ownerId: string,
  abilityId: string,
  defId?: string,
): number {
  const ids = new Set<string>();
  for (const instance of world.summons?.byId.values() ?? []) {
    if (instance.ownerId !== ownerId || instance.abilityId !== abilityId) continue;
    if (defId !== undefined && instance.defId !== defId) continue;
    if (instance.expiresAtMs !== null && instance.expiresAtMs <= world.timeMs) continue;
    const actor = world.actors.get(instance.id);
    if (actor && isAlive(actor)) ids.add(actor.id);
  }
  for (const actor of world.actors.values()) {
    if (!isAlive(actor) || actor.components.enemyAI?.ownerId !== ownerId
      || actor.components.enemyAI.summonAbilityId !== abilityId) continue;
    if (defId !== undefined && actor.defId !== defId) continue;
    ids.add(actor.id);
  }
  return ids.size;
}

/** True when an explicit cap has no remaining active-summon slots. */
export function summonCapReached(
  world: World,
  ownerId: string,
  abilityId: string,
  cap: number | undefined,
  defId?: string,
): boolean {
  return cap !== undefined && activeSummonCount(world, ownerId, abilityId, defId) >= cap;
}

function spawnOptions(value: SpawnSummonsOptions | string | number | undefined): SpawnSummonsOptions {
  if (typeof value === 'string') return { abilityId: value };
  if (typeof value === 'number') return { abilityId: 'direct', summonCap: value };
  return value ?? {};
}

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
  options: SpawnSummonsOptions | string | number = {},
): string[] {
  const ids: string[] = [];
  const config = spawnOptions(options);
  const abilityId = config.abilityId ?? 'direct';
  for (const spec of specs) {
    const def = defs.actors.tryGet(spec.defId);
    if (!def) continue;
    const kind: SummonKind =
      def.kind === 'minion' ? 'minion' : def.kind === 'deployable' ? 'deployable' : 'hazard';
    const radius = spec.radius ?? 5;
    const jitter = spec.jitter ?? 1.5;
    const baseAngle = world.rng.range(0, Math.PI * 2);
    const enemySpawnLimit = def.team === 'enemy' && isEnemyCombatKind(def.kind)
      ? world.enemySpawnLimit
      : undefined;
    for (let i = 0; i < spec.count; i++) {
      // Check after every spawn as well as before the next cast: a multi-spawn
      // spec must not overshoot an active cap by its entire count.
      if (config.summonCap !== undefined
        && summonCapReached(world, ownerId, abilityId, config.summonCap)) continue;
      if (spec.summonCap !== undefined
        && summonCapReached(world, ownerId, abilityId, spec.summonCap, spec.defId)) continue;
      if (enemySpawnLimit !== undefined && (world.enemySpawned ?? 0) >= enemySpawnLimit) continue;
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
      if (enemySpawnLimit !== undefined) world.enemySpawned = (world.enemySpawned ?? 0) + 1;

      // Materialize the actor (apply() only reserves the id/index — spawning actors is
      // this module's job at the content step).
      if (!world.actors.has(res.spawnedId)) {
        const actor = createActor({ id: res.spawnedId, def, pos: res.pos });
        addActor(world, actor);
        const reg = ensureSummonRegistry(world);
        const b = summonBehaviorOf(def);
        const now = world.timeMs;
        // Minions retain owner-scoped persistence. For hazards/deployables, a spawn
        // spec can override the definition-wide choice; otherwise finite is default.
        const infiniteLifetime = kind !== 'minion'
          && (spec.infiniteLifetime ?? (b.infiniteLifetime === true));
        const expiresAtMs = kind === 'minion'
          ? b.lifespanMs !== undefined ? now + b.lifespanMs : null
          : infiniteLifetime
            ? null
            : now + (kind === 'hazard' ? (b.armMs ?? 600) : 0)
              + (b.lifespanMs ?? DEFAULT_GROUND_EFFECT_LIFETIME_MS);
        const inst: SummonInstance = {
          id: actor.id,
          defId: spec.defId,
          kind,
          ownerId,
          ...(config.abilityId !== undefined || config.summonCap !== undefined || spec.summonCap !== undefined
            ? { abilityId }
            : {}),
          spawnedAtMs: now,
          nextPulseAtMs: now + (kind === 'hazard' ? b.armMs ?? 600 : b.pulseMs ?? 800),
          expiresAtMs,
          ...(kind !== 'minion' ? { infiniteLifetime } : {}),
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
/** Deterministic 0..1 hash of an id string (FNV-1a) — per-actor steering spread. */
function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

export function tickSummons(world: World, defs: DefinitionSet, pipeline: CombatPipeline, dtMs: number, map?: MapRuntime): void {
  const reg = world.summons;
  if (!reg || reg.byId.size === 0) return;
  const now = world.timeMs;
  // Shared perception + flow field maintenance (once per tick, serves EVERY
  // minion): the field targets the freshest shared player position and is
  // rebuilt incrementally toward it. Minions without line of sight steer by
  // this field instead of running a private path search each.
  const sharedPlayer = firstLivingPlayer(world);
  if (sharedPlayer) {
    const known = lastKnownPlayerPosition(world, DEFAULT_PERCEPTION_MEMORY_MS);
    if (known) ensureFlowField(world, known);
  }

  for (const inst of [...reg.byId.values()]) {
    const actor = world.actors.get(inst.id);
    if (!actor) {
      removeSummon(world, pipeline, inst, 'missingActor');
      continue;
    }
    // Owner gone / dead → the summon dies with the fight (boss leash, victory, death).
    const owner = world.actors.get(inst.ownerId);
    if (!owner || !isAlive(owner)) {
      removeSummon(world, pipeline, inst, 'ownerDead');
      continue;
    }
    if (!isAlive(actor)) {
      removeSummon(world, pipeline, inst, 'dead');
      continue;
    }
    const def = defs.actors.tryGet(actor.defId);
    if (!def) {
      removeSummon(world, pipeline, inst, 'definitionMissing');
      continue;
    }
    const b = summonBehaviorOf(def);
    // Migrate old records whose missing lifespan meant "until owner death". New
    // records persist their per-instance choice; old records fall back to the def.
    const infiniteLifetime = inst.infiniteLifetime === true
      || (inst.infiniteLifetime === undefined && b.infiniteLifetime === true);
    if (inst.kind !== 'minion' && inst.expiresAtMs === null && !infiniteLifetime) {
      inst.expiresAtMs = inst.spawnedAtMs
        + (inst.kind === 'hazard' ? (b.armMs ?? 600) : 0)
        + (b.lifespanMs ?? DEFAULT_GROUND_EFFECT_LIFETIME_MS);
    }
    // Lifespan expiry goes through the same event/result mutation path as reset.
    if (inst.expiresAtMs !== null && now >= inst.expiresAtMs) {
      removeSummon(world, pipeline, inst, 'expired');
      continue;
    }

    if (inst.kind === 'minion') {
      const target = sharedPlayer;
      if (!target || !target.alive) continue;
      const reach = actor.radius + target.radius + (b.effectRange ?? actor.radius);
      const d = dist(actor.pos, target.pos);
      // Perception: seeing the player myself refreshes the SHARED memory;
      // without line of sight I act on the last position any ally saw
      // (for memoryMs), then give up and hold.
      const sees = !segmentBlocked(world.obstacles, actor.pos, target.pos, 0);
      if (sees) faceActor(actor, target);
      let goal: { x: number; y: number } | null = null;
      let hunting = false;
      if (sees) {
        recordSighting(world, actor.id, target.pos);
        goal = target.pos;
        hunting = true;
      } else {
        goal = lastKnownPlayerPosition(world, b.memoryMs ?? DEFAULT_PERCEPTION_MEMORY_MS);
      }
      if (goal && actor.speed > 0) {
        const goalDist = dist(actor.pos, goal);
        const stopAt = hunting ? reach : Math.max(reach, 0.8);
        if (goalDist > stopAt) {
          // Walk toward the goal at the actor's effective speed (statuses
          // respected). Heading: direct when the way is clear (I see the
          // player), else the shared flow field direction (O(1), one build
          // for all minions), else the A* navigation point as a fallback
          // while no completed field covers this cell. The step itself is
          // resolved against obstacles/bounds/other actors (resolveMove).
          const eff = actor.speed * speedMultiplier(actor);
          let ux = 0;
          let uy = 0;
          let stepLen = 0;
          let haveDir = false;
          if (hunting && !segmentBlocked(world.obstacles, actor.pos, target.pos, actor.radius + 0.02)) {
            ux = (goal.x - actor.pos.x) / goalDist;
            uy = (goal.y - actor.pos.y) / goalDist;
            stepLen = Math.min(goalDist - stopAt + 1e-6, (eff * dtMs) / 1000);
            haveDir = true;
          } else {
            const ff = world.flowField;
            const dir = ff ? flowDirectionAt(ff, actor.pos) : null;
            if (dir && ff) {
              // Crowd spread: aim at the next cell centre nudged sideways by a
              // deterministic per-actor offset, so a thousand bodies do not
              // all chase one point (which jams solid-body separation).
              const off = (hash01(actor.id) - 0.5) * 1.2;
              const ax = actor.pos.x + dir.x * ff.cellSize - dir.y * off;
              const ay = actor.pos.y + dir.y * ff.cellSize + dir.x * off;
              const adx = ax - actor.pos.x;
              const ady = ay - actor.pos.y;
              const alen = Math.hypot(adx, ady);
              if (alen > 1e-9) {
                ux = adx / alen;
                uy = ady / alen;
                stepLen = (eff * dtMs) / 1000;
                haveDir = true;
              }
            } else {
              const nav = navigationPoint(world.obstacles, world.bounds, actor.pos, goal, actor.radius);
              const hd = dist(actor.pos, nav);
              if (hd > 1e-9) {
                ux = (nav.x - actor.pos.x) / hd;
                uy = (nav.y - actor.pos.y) / hd;
                const navIsTarget = dist(nav, goal) < 1e-9;
                stepLen = navIsTarget
                  ? Math.min(goalDist - stopAt + 1e-6, (eff * dtMs) / 1000)
                  : Math.min(hd, (eff * dtMs) / 1000);
                haveDir = true;
              }
            }
          }
          if (haveDir && stepLen > 0) {
            if (hunting) faceActor(actor, target);
            else actor.facing = { x: ux, y: uy };
            actor.vel.x = ux * eff;
            actor.vel.y = uy * eff;
            moveActor(world, actor, { x: actor.pos.x + ux * stepLen, y: actor.pos.y + uy * stepLen }, map ? { map } : {});
          }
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
        if (b.statusId) {
          pipeline.resolveEvent(
            world,
            statusApplyEvent({ sourceId: actor.id, targetId: target.id, statusId: b.statusId, abilityId: b.abilityId }),
          );
          resolveStatusReactions(world, defs, pipeline, target.id, b.statusId, actor.id, b.abilityId);
        }
        if (b.knockback) {
          applyKnockback(world, {
            sourceId: actor.id,
            targetId: target.id,
            distance: b.knockback.distance,
            durationMs: b.knockback.durationMs,
          });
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
          resolveStatusReactions(world, defs, pipeline, target.id, b.statusId, actor.id, b.abilityId);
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

/**
 * Expire time-limited summons without advancing movement, pulses, or status timers.
 * Scene transitions use this with the shared session clock while a scene is inactive.
 */
export function expireSummons(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  now = world.timeMs,
): void {
  const reg = world.summons;
  if (!reg) return;
  for (const inst of [...reg.byId.values()]) {
    const def = defs.actors.tryGet(inst.defId);
    const b = def ? summonBehaviorOf(def) : undefined;
    const infiniteLifetime = inst.infiniteLifetime === true
      || (inst.infiniteLifetime === undefined && b?.infiniteLifetime === true);
    if (inst.kind !== 'minion' && inst.expiresAtMs === null && !infiniteLifetime && b) {
      inst.expiresAtMs = inst.spawnedAtMs
        + (inst.kind === 'hazard' ? (b.armMs ?? 600) : 0)
        + (b.lifespanMs ?? DEFAULT_GROUND_EFFECT_LIFETIME_MS);
    }
    if (inst.expiresAtMs !== null && now >= inst.expiresAtMs) {
      removeSummon(world, pipeline, inst, 'expired');
    }
  }
}

/** Resolve one lifecycle removal through the combat-event pipeline. */
function removeSummon(
  world: World,
  pipeline: CombatPipeline,
  inst: SummonInstance,
  reason: SummonRemoveReason,
): void {
  pipeline.resolveEvent(
    world,
    summonRemoveEvent({ sourceId: inst.ownerId, targetId: inst.id, reason }),
  );
}

/** Remove every summon of an owner (used on leash reset / victory) through events. */
export function clearSummons(world: World, pipeline: CombatPipeline, ownerId?: string): void {
  const reg = world.summons;
  if (!reg) return;
  for (const inst of [...reg.byId.values()]) {
    if (ownerId !== undefined && inst.ownerId !== ownerId) continue;
    pipeline.resolveEvent(
      world,
      summonRemoveEvent({
        sourceId: ownerId ?? 'world',
        targetId: inst.id,
        reason: 'reset',
      }),
    );
  }
}
