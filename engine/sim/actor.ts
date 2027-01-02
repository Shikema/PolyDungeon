// engine/sim/actor.ts
// Generic live actor model: gameplay STATE ONLY. No DOM, no canvas, no rendering, no
// class/economy/boss-content hard-wiring. Optional capabilities arrive via components.

import type { ActorDef, StatusModifiers } from '../core/definitions.js';
import type { ActorKind, DamageType, Element, PhaseId, Team } from '../core/types.js';
import type { Vec2 } from '../core/math.js';
import type { LocomotionDef } from '../core/locomotion.js';
import { createLocomotionDef } from '../core/locomotion.js';
import type { SkillsetComponent } from '../core/skillset.js';
import { createHeroAbilityComponent, type HeroAbilityComponent } from '../core/hero_abilities.js';
import type { HeroProgressionComponent } from '../core/hero_progression.js';

/** Live stat block. Rates/scaling formulas are UNDECIDED — no balance constants here. */
export interface Stats {
  attack: number;
  defense: number;
}

export interface StatusInstance {
  statusId: string;
  sourceId: string;
  remainingMs: number;
  stacks: number;
  /** Time accumulated toward the next DoT tick. */
  tickAccumMs: number;
  tickIndex: number;
  abilityId?: string;
  /** DoT data folded from the status definition by the pipeline (apply stays result-driven). */
  tickEveryMs?: number;
  tickAmount?: number;
  tickDamageType?: DamageType;
  /** Modifiers folded from the status definition at preview time. */
  modifiers?: StatusModifiers;
  /** Stack-scaling rule folded from the definition. */
  perStack?: boolean;
  /** Freeze threshold folded from the definition (N stacks → stun). */
  stunAtStacks?: number;
  /** Optional pursuit-taunt marker folded from the status definition. */
  taunt?: boolean;
}

/** Serializable, absolute-time state for one in-progress ability cast. */
export interface AbilityCastState {
  abilityId: string;
  startedAtMs: number;
  completesAtMs: number;
  /** Folded from AbilityDef so the view can show a cue without definitions. */
  animationId?: string;
  /** Frozen elemental payload for a rotation ability started before save/load. */
  element?: Element;
  /** Explicit target, when the ability has one. */
  targetId?: string;
  /** Captured ground target or target position at activation. */
  targetPos?: Vec2;
  /** Scene-owned actor pool captured at activation; absent means the world pool. */
  targetPool?: string[];
  /** Independent ally chosen for healing/cleanse/buff support at activation. */
  supportTargetId?: string;
}

/** Optional ability runtime component. Cooldowns store absolute ready-at timestamps. */
export interface AbilityComponent {
  cooldowns: Record<string, number>;
  cast?: AbilityCastState;
}

/** Serializable, bounded memory used by enemy ability AI. */
export interface EnemyAbilityMemory {
  recentAbilityIds: string[];
  lastAbilityId: string | null;
  lastCastAtMs: Record<string, number>;
  castsSince: Record<string, number>;
  castsTotal: number;
}

/** Serializable encounter state; immutable kit data remains on ActorDef.enemyKit. */
export interface CastControlComponent {
  /** Fear blocks new casts but does not cancel an already-active cast. */
  fearUntilMs?: number;
  /** Interrupt cancels the current cast and briefly blocks a replacement. */
  interruptUntilMs?: number;
  /** Pause freezes active cast progression and delays cooldown readiness. */
  pauseUntilMs?: number;
  pauseDurationMs?: number;
  /** Boss controller uses this marker; ordinary ability AI uses abilities.cast. */
  patternCasting?: boolean;
  patternId?: string;
  /** Internal once-per-pause marker for boss AI cooldown timestamps. */
  pauseCooldownShifted?: boolean;
}

export interface EnemyAiComponent {
  hpMultiplier: number;
  ownerId?: string;
  summonWavesTriggered: number;
  /** A partially spawned wave remains here across saves and spawn-cap retries. */
  pendingSummonDefIds: string[];
  /** Set on full encounter adds when an explicit ability/wave cap tracks them. */
  summonAbilityId?: string;
  abilityMemory: EnemyAbilityMemory;
}

export const ENEMY_AI_RECENT_WINDOW = 4;

export function createEnemyAiComponent(): EnemyAiComponent {
  return {
    hpMultiplier: 1,
    summonWavesTriggered: 0,
    pendingSummonDefIds: [],
    abilityMemory: {
      recentAbilityIds: [],
      lastAbilityId: null,
      lastCastAtMs: {},
      castsSince: {},
      castsTotal: 0,
    },
  };
}

/** Record an accepted enemy activation without affecting player/hero ability memory. */
export function rememberEnemyAbilityCast(actor: Actor, abilityId: string, timeMs: number): void {
  const component = actor.components.enemyAI;
  if (!component) return;
  const memory = component.abilityMemory;
  memory.recentAbilityIds.push(abilityId);
  if (memory.recentAbilityIds.length > ENEMY_AI_RECENT_WINDOW) memory.recentAbilityIds.shift();
  memory.lastAbilityId = abilityId;
  memory.lastCastAtMs[abilityId] = timeMs;
  for (const id of Object.keys(memory.castsSince)) memory.castsSince[id] += 1;
  memory.castsSince[abilityId] = 0;
  memory.castsTotal += 1;
}

/** Serializable active-dodge and cooldown state. Absolute times use world.timeMs. */
export interface DodgeComponent {
  cooldownUntilMs: number;
  activeUntilMs?: number;
  /** Normalized direction captured from the current movement input. */
  direction?: Vec2;
  /** Base dash speed captured at activation; status multipliers apply during movement. */
  speed?: number;
}

/** Serializable autonomous patrol state. Waypoints are cycled in order. */
export interface LocomotionComponent {
  mode: 'ground' | 'fly';
  waypoints: Vec2[];
  waypointIndex: number;
  speed: number;
  arrivalRadius: number;
}

export const DEFAULT_LOCOMOTION_ARRIVAL_RADIUS = 0.25;

/** Create an owned live component from a validated serializable definition. */
export function createLocomotionComponent(def: LocomotionDef, defaultSpeed: number): LocomotionComponent {
  const locomotion = createLocomotionDef(def);
  return {
    mode: locomotion.mode,
    waypoints: locomotion.waypoints,
    waypointIndex: 0,
    speed: locomotion.speed ?? defaultSpeed,
    arrivalRadius: locomotion.arrivalRadius ?? DEFAULT_LOCOMOTION_ARRIVAL_RADIUS,
  };
}

/**
 * Optional components. A generic actor MAY carry any of these; none are required, and
 * minions/deployables/hazards are represented by attached components rather than being
 * forced fields of a monolithic actor.
 */
export interface ActorComponents {
  statuses?: StatusInstance[];
  abilities?: AbilityComponent;
  /** Owned passive/automatic skills, levels and authored synergy state. */
  skillset?: SkillsetComponent;
  /** Presentation-only hero activation feedback; absent in old saves and generic actors. */
  heroAbilities?: HeroAbilityComponent;
  /** Serializable XP/level, manual stat choices and current-kit ascension state. */
  heroProgression?: HeroProgressionComponent;
  /** Enemy-only encounter, summon-wave and ability-decision state. */
  enemyAI?: EnemyAiComponent;
  /** Serializable cast interruption/fear/pause state; absent for ordinary actors. */
  castControl?: CastControlComponent;
  dodge?: DodgeComponent;
  locomotion?: LocomotionComponent;
  ai?: { controllerId: string };
  minion?: { ownerId: string; defId: string };
  deployable?: { ownerId: string; defId: string; expiresAtMs?: number };
  hazard?: { ownerId: string; defId: string; armedAtMs?: number };
}

export interface Actor {
  id: string;
  defId: string;
  kind: ActorKind;
  team: Team;
  pos: Vec2;
  vel: Vec2;
  hp: number;
  maxHp: number;
  stats: Stats;
  facing: Vec2;
  radius: number;
  speed: number;
  alive: boolean;
  immuneTo: DamageType[];
  /**
   * True for a non-solid floor effect (acid, lava, trap, ground deployable).
   * Old snapshots may omit it; hazard/deployable kinds retain the legacy fallback.
   * This does not change whether an effect can be targeted by an area ability.
   */
  groundZone?: boolean;
  /**
   * Runtime invulnerability (NOT a def): while true, every incoming damage event is
   * fully blocked and an execution is rejected. Set/cleared by the engine (the boss
   * controller grants it to the caster while an `invulnerableWhileCasting` beat runs).
   */
  invulnerable?: boolean;
  /** Explicit boss phase identity; set for phased actors, absent for phase-less elites. */
  phase?: PhaseId;
  components: ActorComponents;
}

export interface CreateActorOptions {
  id: string;
  def: ActorDef;
  pos?: Vec2;
  /** Optional stat override for tests/content; defaults to 0 (formulas undecided). */
  stats?: Partial<Stats>;
}

export function createActor(opts: CreateActorOptions): Actor {
  const { id, def, pos, stats } = opts;
  const components: ActorComponents = {};
  if (def.locomotion) components.locomotion = createLocomotionComponent(def.locomotion, def.speed);
  // The marker is runtime state only. The immutable profile/pattern pool stays on
  // ActorDef; the scene owns the actual controller and its mutable attack state.
  if (def.ai) components.ai = { controllerId: id };
  if (def.hero) components.heroAbilities = createHeroAbilityComponent(def.hero);
  if (def.enemyKit || def.ai?.profile === 'abilities') components.enemyAI = createEnemyAiComponent();
  return {
    id,
    defId: def.id,
    kind: def.kind,
    team: def.team,
    pos: pos ? { x: pos.x, y: pos.y } : { x: 0, y: 0 },
    vel: { x: 0, y: 0 },
    hp: def.maxHp,
    maxHp: def.maxHp,
    stats: { attack: stats?.attack ?? 0, defense: stats?.defense ?? 0 },
    // Primitive assemblies are authored facing local -Y; legacy actors retain the
    // original +Y default. The view adapter rotates assembled parts from this state.
    facing: def.assembly ? { x: 0, y: -1 } : { x: 0, y: 1 },
    groundZone: def.summonBehavior?.groundZone ?? (def.kind === 'hazard' || def.kind === 'deployable' ? true : undefined),
    radius: def.radius,
    speed: def.speed,
    alive: true,
    immuneTo: def.immuneTo ? [...def.immuneTo] : [],
    phase: def.phase,
    components,
  };
}

/** Attach an optional component; throws on double-attach of the same slot. */
export function attach<K extends keyof ActorComponents>(
  actor: Actor,
  key: K,
  value: NonNullable<ActorComponents[K]>,
): void {
  if (actor.components[key] !== undefined) {
    throw new Error(`attach: component '${String(key)}' already present on '${actor.id}'`);
  }
  actor.components[key] = value;
}

export function detach<K extends keyof ActorComponents>(actor: Actor, key: K): void {
  delete actor.components[key];
}

export function hasComponent<K extends keyof ActorComponents>(actor: Actor, key: K): boolean {
  return actor.components[key] !== undefined;
}

export function isAlive(actor: Actor): boolean {
  return actor.alive && actor.hp > 0;
}

/** Whether an actor is a floor effect rather than a solid body. */
export function isGroundEffectActor(actor: Actor): boolean {
  return actor.groundZone ?? (actor.kind === 'hazard' || actor.kind === 'deployable');
}
