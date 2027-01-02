// engine/sim/simulation.ts
// Deterministic fixed-step simulation loop. Same (world, dt, inputs) ⇒ same result.
// Pause/resume, fixed-timestep accumulator, input queue, movement intents, status
// timers + DoT ticks resolved through the SAME combat-event pipeline.

import type { World } from './world.js';
import type { Actor } from './actor.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { DefinitionSet } from '../core/definitions.js';
import type { InputCommand, AbilityActionInput, DodgeRequest } from './input.js';
import { normalizeCommand } from './input.js';
import { isDodgeActive, requestDodge, DODGE_SPEED_MULTIPLIER } from './dodge.js';
import { collectDotTicks, commitStatusTimers } from '../core/combat.js';
import { moveActor, pruneExpiredObstacles } from './collision.js';
import { isStunned, speedMultiplier } from '../core/status.js';
import { clamp } from '../core/math.js';
import { requestAbility, tickAbilityCasts } from './abilities.js';
import { tickLocomotion } from './locomotion.js';
import { tickProjectiles } from './projectiles.js';
import { tickSkillset } from './skillset.js';
import { tickHeroAbilities } from './hero-scheduler.js';
import type { MapEvent } from '../core/map.js';
import type { MapRuntime } from './map.js';
import { requestMapDodge, tickMap } from './map.js';

/** Base fixed timestep: 60 Hz simulation (rendering is decoupled and may run faster). */
export const FIXED_STEP_MS = 1000 / 60;

export interface Simulation {
  readonly world: World;
  readonly pipeline: CombatPipeline;
  /** Optional immutable definitions; normally supplied by the pipeline factory. */
  readonly definitions?: DefinitionSet;
  paused: boolean;
  /** Wall-time accumulator for variable-rate callers (e.g. requestAnimationFrame). */
  accumulatorMs: number;
  /** Pending per-actor movement intents for the next fixed step. */
  pendingMoves: Map<string, { moveX: number; moveY: number }>;
  /** Pending discrete actions queued via enqueueCommand. */
  pendingActions: Array<{ actorId: string; action: AbilityActionInput }>;
  /** Pending one-shot dodge requests, snapshotted with their movement direction. */
  pendingDodges: DodgeRequest[];
  /** Transient scene-owned pool for automatic hero abilities; set by each scene adapter. */
  heroTargetPool?: readonly string[];
}

export interface SimulationOptions {
  /** Explicit definitions override (useful for custom pipelines and tests). */
  definitions?: DefinitionSet;
}

export function createSimulation(world: World, pipeline: CombatPipeline, options: SimulationOptions = {}): Simulation {
  return {
    world,
    pipeline,
    definitions: options.definitions ?? pipeline.definitions,
    paused: false,
    accumulatorMs: 0,
    pendingMoves: new Map(),
    pendingActions: [],
    pendingDodges: [],
  };
}

export function pause(sim: Simulation): void {
  sim.paused = true;
}

export function resume(sim: Simulation): void {
  sim.paused = false;
}

/**
 * Queue commands for the next step(s). Movement is a persistent intent (last command
 * wins); actions are discrete and consumed on the next step. Using the queue for
 * movement makes frame-rate variance irrelevant: the same commands at any wall-clock
 * cadence produce the same fixed-step sequence.
 */
export function enqueueCommands(sim: Simulation, commands: readonly InputCommand[]): void {
  for (const c of commands) {
    const n = normalizeCommand(c);
    sim.pendingMoves.set(c.actorId, { moveX: n.moveX, moveY: n.moveY });
    if (c.actions && c.actions.length) {
      for (const a of c.actions) {
        // Snapshot explicit requests too: callers may reuse/mutate a command object
        // after enqueueing it, and the fixed-step input must remain deterministic.
        const action: AbilityActionInput = typeof a === 'string'
          ? a
          : {
              abilityId: a.abilityId,
              ...(a.targetId !== undefined ? { targetId: a.targetId } : {}),
              ...(a.targetPos !== undefined ? { targetPos: { ...a.targetPos } } : {}),
              ...(a.targetPool !== undefined ? { targetPool: [...a.targetPool] } : {}),
            };
        sim.pendingActions.push({ actorId: c.actorId, action });
      }
    }
    if (c.dodge) {
      const length = Math.hypot(n.moveX, n.moveY);
      sim.pendingDodges.push({
        actorId: c.actorId,
        direction: length > 1e-9
          ? { x: n.moveX / length, y: n.moveY / length }
          : { x: 0, y: 0 },
      });
    }
  }
}

/**
 * Advance the simulation by exactly one fixed step.
 * Order (deterministic): time → dodge requests/movement → movement intents → autonomous
 * locomotion → status timers/DoT → due ability casts → queued ability actions → tick counter.
 */
function stepFixedInternal(sim: Simulation, dtMs: number, map?: MapRuntime): MapEvent[] {
  if (sim.paused) return [];
  if (!(dtMs > 0)) throw new Error(`stepFixed: dtMs must be > 0, got ${dtMs}`);

  const world = sim.world;
  const definitions = sim.definitions ?? sim.pipeline.definitions;

  // 1. Clock. The standalone map is supplied explicitly by stepMapFixed; the
  // ordinary World simulation never acquires or stores a map runtime.
  world.timeMs += dtMs;
  pruneExpiredObstacles(world);
  if (map) {
    map.timeMs = world.timeMs;
    map.tick = world.tick;
  }

  // 2. Consume one-shot dodge requests before movement so their direction and
  // invulnerability window apply to this fixed step.
  const dodgeRequests = sim.pendingDodges.splice(0, sim.pendingDodges.length);
  for (const request of dodgeRequests) {
    if (!map) {
      requestDodge(world, request.actorId, request.direction);
      continue;
    }
    const actor = world.actors.get(request.actorId);
    if (!actor || actor.components.abilities?.cast || isStunned(actor)) continue;
    const result = requestMapDodge(map, request.actorId, request.direction);
    const mapActor = map.actors.get(request.actorId);
    if (!result.accepted || !mapActor?.dodge) continue;
    // The combat component is only the existing invulnerability/readout view of the
    // canonical map dodge, not a second movement controller.
    const component = actor.components.dodge ?? { cooldownUntilMs: 0 };
    actor.components.dodge = {
      ...component,
      cooldownUntilMs: mapActor.dodgeCooldownUntilMs,
      activeUntilMs: world.timeMs + mapActor.dodge.durationMs,
      direction: { ...mapActor.dodge.direction },
      speed: actor.speed * DODGE_SPEED_MULTIPLIER,
    };
  }

  // 3. Active dodge movement overrides ordinary input. It uses resolveMove, so walls
  // and arena bounds still apply; facing is deliberately left to movement/auto-attack.
  for (const actor of world.actors.values()) {
    if (map?.actors.get(actor.id)?.dodge) continue;
    if (!actor.alive || actor.components.abilities?.cast || !isDodgeActive(actor, world.timeMs)) continue;
    const dodge = actor.components.dodge!;
    const direction = dodge.direction;
    const baseSpeed = dodge.speed ?? actor.speed * DODGE_SPEED_MULTIPLIER;
    const speed = baseSpeed * speedMultiplier(actor);
    actor.vel.x = direction ? direction.x * speed : 0;
    actor.vel.y = direction ? direction.y * speed : 0;
    // Do not derive or overwrite facing here: automatic attacks may intentionally
    // keep facing a target while the dodge uses the captured movement vector.
    const dtSec = dtMs / 1000;
    moveActor(world, actor, {
      x: actor.pos.x + actor.vel.x * dtSec,
      y: actor.pos.y + actor.vel.y * dtSec,
    }, map ? { map } : {});
  }

  // 4. Movement intents (nothing queued = no movement this step)
  for (const [actorId, mv] of sim.pendingMoves) {
    const actor = world.actors.get(actorId);
    if (!actor || !actor.alive) continue;
    const mapActor = map?.actors.get(actorId);
    if (mapActor?.dodge || mapActor?.knockback) continue;
    // A timed cast roots the caster, including during an active dodge. Forced
    // displacement (pull/knockback) remains handled after the fixed step.
    if (actor.components.abilities?.cast) {
      actor.vel.x = 0;
      actor.vel.y = 0;
      continue;
    }
    if (isDodgeActive(actor, world.timeMs)) continue;
    // An attached locomotion component owns autonomous movement for this actor.
    // Explicit player input and legacy actors keep the original path above.
    if (actor.components.locomotion) continue;
    const dtSec = dtMs / 1000;
    // Slippery floor (arena modifier): the PLAYER's velocity eases toward the
    // desired velocity (inertia) and glides to a stop when input is released.
    // A hard stun (speedMultiplier 0) still stops instantly.
    const slipperyPlayer = world.slippery === true && actor.team === 'player';
    if (mv.moveX === 0 && mv.moveY === 0) {
      if (!slipperyPlayer) continue;
      if (speedMultiplier(actor) === 0) {
        actor.vel.x = 0;
        actor.vel.y = 0;
        continue;
      }
      const decay = Math.max(0, 1 - dtSec * 7);
      actor.vel.x *= decay;
      actor.vel.y *= decay;
      if (Math.hypot(actor.vel.x, actor.vel.y) < 0.05) {
        actor.vel.x = 0;
        actor.vel.y = 0;
        continue;
      }
      moveActor(world, actor, { x: actor.pos.x + actor.vel.x * dtSec, y: actor.pos.y + actor.vel.y * dtSec }, map ? { map } : {});
      continue;
    }
    const effSpeed = actor.speed * speedMultiplier(actor); // statuses: slow / stun (0)
    const desiredX = mv.moveX * effSpeed;
    const desiredY = mv.moveY * effSpeed;
    if (slipperyPlayer && effSpeed > 0) {
      const blend = Math.min(1, dtSec * 9);
      actor.vel.x += (desiredX - actor.vel.x) * blend;
      actor.vel.y += (desiredY - actor.vel.y) * blend;
    } else {
      actor.vel.x = desiredX;
      actor.vel.y = desiredY;
    }
    if (mv.moveX !== 0 || mv.moveY !== 0) {
      const len = Math.hypot(mv.moveX, mv.moveY);
      actor.facing = { x: mv.moveX / len, y: mv.moveY / len };
    }
    const target = { x: actor.pos.x + actor.vel.x * dtSec, y: actor.pos.y + actor.vel.y * dtSec };
    moveActor(world, actor, target, map ? { map } : {});
  }
  // Clear velocities for actors with no intent (they stop when the key is released),
  // except while an active dodge owns the movement; timed casts always root.
  for (const actor of world.actors.values()) {
    if (actor.components.abilities?.cast || (!sim.pendingMoves.has(actor.id) && !isDodgeActive(actor, world.timeMs))) {
      actor.vel.x = 0;
      actor.vel.y = 0;
    }
  }

  // Autonomous locomotion runs after ordinary input/dodge ownership is resolved.
  // It is before status timers, matching the speed rules used by ordinary movement.
  tickLocomotion(world, dtMs, map);

  // 5. Status timers + DoT ticks through the SAME combat-event pipeline
  for (const actor of world.actors.values()) {
    if (!actor.alive) continue;
    const ticks = collectDotTicks(actor, dtMs);
    for (const t of ticks) sim.pipeline.resolveEvent(world, t);
    commitStatusTimers(actor, dtMs);
  }

  // 5b. Existing projectiles sweep through actors and obstacles before new casts
  //     spawn. New shots wait until the next fixed step rather than moving before
  //     their activation timestamp.
  tickProjectiles(world, sim.pipeline, dtMs);

  // 5. Due casts resolve after status timers, so statuses applied by a cast get
  //    their full duration starting on the following step.
  if (definitions) tickAbilityCasts(world, definitions, sim.pipeline);

  // 6. Discrete ability actions. They are consumed exactly once, even when an
  //    activation is rejected (unknown id, cooldown, invalid target, etc.).
  const actions = sim.pendingActions.splice(0, sim.pendingActions.length);
  if (definitions) {
    for (const { actorId, action } of actions) {
      requestAbility(world, definitions, sim.pipeline, actorId, action);
    }
  }

  // 6b. Owned passive/automatic skills run without any player-facing action. They
  // use the same ability runtime and therefore share cooldowns/projectile lifecycle.
  if (definitions) {
    tickSkillset(world, definitions, sim.pipeline);
    tickHeroAbilities(world, definitions, sim.pipeline, sim.heroTargetPool, dtMs);
  }

  // 7. Canonical map physics, then the shared tick counter. The map receives the
  // already-advanced clock and emits events for the session's combat pipeline.
  const mapEvents = map ? tickMap(map, dtMs, world.timeMs) : [];
  world.tick += 1;
  return mapEvents;
}

/** Ordinary fixed step for retained arenas and all existing non-map callers. */
export function stepFixed(sim: Simulation, dtMs: number = FIXED_STEP_MS): void {
  stepFixedInternal(sim, dtMs);
}

/**
 * Fixed step for the replacement map. The map runtime is an explicit argument,
 * never a World property or Actor component, and its events are returned to the
 * session for the ordinary combat-event pipeline.
 */
export function stepMapFixed(
  sim: Simulation,
  map: MapRuntime,
  dtMs: number = FIXED_STEP_MS,
): MapEvent[] {
  return stepFixedInternal(sim, dtMs, map);
}

/**
 * Variable-rate entry point (render loop calls this): feeds `dtMs` of wall time into
 * the fixed-step accumulator and executes however many whole steps are due. Returns
 * the number of steps executed. Never executes partial steps — determinism first.
 */
export function advance(sim: Simulation, dtMs: number): number {
  if (sim.paused) return 0;
  if (!(dtMs > 0)) return 0;
  sim.accumulatorMs = clamp(sim.accumulatorMs + dtMs, 0, FIXED_STEP_MS * 10); // cap catch-up
  let steps = 0;
  while (sim.accumulatorMs >= FIXED_STEP_MS) {
    sim.accumulatorMs -= FIXED_STEP_MS;
    stepFixed(sim, FIXED_STEP_MS);
    steps += 1;
  }
  return steps;
}

/** Back-compat alias used by the plan: step(world, dt, inputs) — via a sim instance. */
export function stepWithInputs(sim: Simulation, dtMs: number, inputs: readonly InputCommand[]): void {
  enqueueCommands(sim, inputs);
  stepFixed(sim, dtMs);
}
