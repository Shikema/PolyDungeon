// engine/sim/boss.ts
// Soulslike boss state machine. Loop: idle → telegraph → active (detonation) →
// recovery (punish window) → idle. Data-driven patterns (BossPatternDef) describe
// timings, danger geometry, safe segments, and phase constraints. Explicit PhaseId
// identity — no implicit zero-based indexing.
//
// The machine resolves its attacks through the SAME combat-event path:
//  - attack start   → bossAttack event (phase-gated by the pipeline)
//  - detonation     → damage event (ordinary hit) OR execute event (explicit boss-AoE
//                     execution, only when the pattern opts in and the target stayed
//                     in the danger area).

import type { World } from './world.js';
import { getActor } from './world.js';
import type { Actor } from './actor.js';
import { createEnemyAiComponent, isAlive } from './actor.js';
import { faceActor } from './facing.js';
import type { AbilityDef, DefinitionSet, BossPatternDef, BossPatternStage, ZoneShape, SafeSpawnRule, SummonSpec, PullSpec, TempWallSpec, SafeZoneMode } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import { statusRemoveEvent } from '../core/events.js';
import type { PhaseId } from '../core/types.js';
import { nextPhase } from '../core/types.js';
import type { Vec2 } from '../core/math.js';
import { dist } from '../core/math.js';
import { bossAttackEvent, damageEvent, executeEvent } from '../core/events.js';
import { spawnSummons, clearSummons } from './summons.js';
import { buildAiSituation, choosePattern, createAiMemory, dropPendingFollowUp, onCooldown, rememberCast, samplePlanFrozen, type AiMemory, type AiProfile } from './ai.js';
import { speedMultiplier } from '../core/status.js';
import { applyPull, clearPulls, clearKnockbacks } from './pulls.js';
import { clearPerception } from './perception.js';
import { clearFlowField } from './flowfield.js';
import { invalidateActorGrid, pruneExpiredObstacles, segmentBlocked, spawnWallSegment } from './collision.js';
import { clearEncounterAdds, countEncounterAdds } from './encounter.js';
import { tauntedLivingPlayer } from './targeting.js';
import {
  castFeared,
  castInterrupted,
  castPaused,
  syncPatternCastState,
} from './cast-control.js';

export type BossAttackStage = 'telegraph' | 'active' | 'recovery';

export interface BossAttackState {
  patternId: string;
  stage: BossAttackStage;
  /** Time spent in the current stage. */
  stageElapsedMs: number;
  /** Attack origin: the boss position at telegraph start. Zones are relative to it. */
  origin: Vec2;
  /** True once the active-window detonation has been resolved. */
  detonated: boolean;
  /** Damage ticks already applied inside the current beat's active window. */
  ticksDone: number;
  /**
   * Safe zones resolved from the current beat's `safeSpawn` rule at beat entry
   * (random spawn near the player). Relative to `origin`, no aim rotation.
   */
  spawnedSafe: ZoneShape[] | null;
  /** Rolled active-window duration for the current beat (null until rolled). */
  activeMsRolled: number | null;
  /** Aim rotation in degrees added to all pattern zones (0 when the pattern is fixed). */
  aimDeg: number;
  /** Which beat of a multi-stage pattern is current (0 for single-shot patterns). */
  stageIndex: number;
}

/** One resolved beat (single-shot patterns resolve to exactly one beat). */
export interface PatternBeat {
  telegraphMs: number;
  activeMs: number;
  /** First danger shape, retained for legacy consumers and content introspection. */
  dangerArea: ZoneShape;
  /** Complete danger footprint. A hit is resolved once if ANY area contains the target. */
  dangerAreas: ZoneShape[];
  safeSegments?: ZoneShape[];
  /** How the static safe segments combine for this beat. */
  safeMode: SafeZoneMode;
  execution?: boolean;
  abilityId?: string;
  hint?: string;
  /** Continuous damage inside the active window (tick period, ms). */
  damageTickMs?: number;
  /** When the spin runs: 'telegraph' (charge, then one hit) or 'active' (charge, then spin + tick damage). */
  spinDuring?: 'telegraph' | 'active';
  /** Random safe circle spawned near the player at beat entry. */
  safeSpawn?: SafeSpawnRule;
  /** Summons spawned when the beat's telegraph starts. */
  summon?: SummonSpec[];
  /** Optional per-owner active-summon cap for this beat; absent means unlimited. */
  summonCap?: number;
  /** Caster is invulnerable for the whole beat (telegraph + active). */
  invulnerableWhileCasting?: boolean;
  /** Random active-window duration rolled per beat entry (median = (min+max)/2). */
  randomActiveMs?: { min: number; max: number };
  /** Effective active duration for THIS beat (rolled for randomActiveMs, else activeMs). */
  activeRolledMs?: number;
  /** Forced displacement on the active window (hook/drag). */
  pull?: PullSpec;
  /** Aim follows the player during the telegraph until this many ms before active. */
  aimTrackLockMs?: number;
  /** Temporary walls raised at beat entry (local frame; see TempWallSpec). */
  tempWalls?: TempWallSpec[];
}

interface BeatSource {
  telegraphMs?: number;
  activeMs?: number;
  dangerArea?: ZoneShape;
  dangerAreas?: ZoneShape[];
  safeSegments?: ZoneShape[];
  safeMode?: SafeZoneMode;
  execution?: boolean;
  abilityId?: string;
  hint?: string;
  damageTickMs?: number;
  spinDuring?: 'telegraph' | 'active';
  safeSpawn?: SafeSpawnRule;
  summon?: SummonSpec[];
  summonCap?: number;
  invulnerableWhileCasting?: boolean;
  randomActiveMs?: { min: number; max: number };
  pull?: PullSpec;
  aimTrackLockMs?: number;
  tempWalls?: TempWallSpec[];
}

function normalizeBeat(source: BeatSource): PatternBeat | null {
  // `dangerAreas` is the complete composite footprint. The singular field is a
  // legacy fallback, not an additional area to prepend (which would duplicate it).
  const dangerAreas = source.dangerAreas !== undefined
    ? [...source.dangerAreas]
    : source.dangerArea !== undefined
      ? [source.dangerArea]
      : [];
  const dangerArea = dangerAreas[0];
  if (dangerArea === undefined || source.telegraphMs === undefined || source.activeMs === undefined) return null;
  const composite = source.dangerAreas !== undefined || dangerAreas.length > 1;
  return {
    telegraphMs: source.telegraphMs,
    activeMs: source.activeMs,
    dangerArea,
    dangerAreas,
    safeSegments: source.safeSegments,
    safeMode: source.safeMode ?? (composite ? 'intersection' : 'union'),
    execution: source.execution,
    abilityId: source.abilityId,
    hint: source.hint,
    damageTickMs: source.damageTickMs,
    spinDuring: source.spinDuring,
    safeSpawn: source.safeSpawn,
    summon: source.summon,
    summonCap: source.summonCap,
    invulnerableWhileCasting: source.invulnerableWhileCasting,
    randomActiveMs: source.randomActiveMs,
    pull: source.pull,
    aimTrackLockMs: source.aimTrackLockMs,
    tempWalls: source.tempWalls,
  };
}

/**
 * Resolve a pattern into its ordered beats. Single-shot patterns (no `stages`) are a
 * one-beat list built from the top-level fields. Composite beats expose every danger
 * area while retaining `dangerArea` as the first area for backwards compatibility.
 */
export function patternBeats(pattern: BossPatternDef): PatternBeat[] {
  if (pattern.stages && pattern.stages.length > 0) {
    return pattern.stages.flatMap((stage: BossPatternStage) => {
      const beat = normalizeBeat(stage);
      return beat ? [beat] : [];
    });
  }
  const beat = normalizeBeat(pattern);
  return beat ? [beat] : [];
}

/** Content-provided phase trigger: when hp <= hpBelow * maxHp, request transition. */
export interface PhaseTrigger {
  hpBelow: number; // 0..1
  to: PhaseId;
}

export interface BossController {
  bossId: string;
  /** The phase the boss starts in (used by resetBossFight). */
  initialPhase: PhaseId;
  /** Arena spawn position restored by resetBossFight, including for mobile elites. */
  initialPos: Vec2;
  /** Explicit current phase (kept in sync with the boss actor's `phase`). */
  current: PhaseId;
  /** Phase-less elites use a fixed event key but never transition between boss phases. */
  phaseLess: boolean;
  attack: BossAttackState | null;
  /** Background (parallel-threat) attack slot; null when no background cast is live. */
  backgroundAttack: BossAttackState | null;
  /** Whether parallel (background) threats may run alongside the main cast. */
  parallelThreats: boolean;
  /** Arena echo modifier: every 2nd successful main cast is duplicated into the background slot. */
  echoEverySecondCast: boolean;
  /**
   * Stagger (Q8): multiplies the current recovery while a punish stun is active
   * (1 = normal). The Q8 observer sets it to 0.75 on the third punish hit.
   */
  recoveryCut: number;
  /** Direct player hits counted in the current recovery/punish window. */
  punishHitCount: number;
  /** Serializable identity of that window; changed when a new recovery opens. */
  punishWindowKey: string | null;
  /** One stagger per recovery window; reset when a new window opens. */
  punishStaggered: boolean;
  /** Successful main casts started so far (drives the echo parity). */
  mainCastCount: number;
  /** Deferred transition (requested while an attack or phase shift was in progress). */
  pendingPhase: PhaseId | null;
  /** Duration of the invulnerable phase-shift window (ms); 0 = disabled. */
  phaseTransitionMs: number;
  /** Active phase-shift event: boss invulnerable, statuses cleared, no attack. */
  transition: { from: PhaseId; to: PhaseId; remainingMs: number; totalMs: number } | null;
  /** Legacy round-robin cursor (kept for compatibility; pattern ORDER is random now). */
  patternCursor: number;
  /** Optional content-owned allow-list; null means the controller's complete phase pool. */
  patternIds: string[] | null;
  /** Content-owned random-pool metadata; saved patternIds remain the authoritative subset. */
  patternPool?: 'boss';
  patternCount?: number;
  /** Test/debug hook: when set, the next pattern started is THIS id (bypassing the roll). */
  forceNextPattern: string | null;
  /** Test/debug hook for the background slot (same semantics as forceNextPattern). */
  forceNextParallelPattern: string | null;
  /** The last MAIN-rotation pattern started (background casts do not overwrite it). */
  lastPatternId: string | null;
  /** AI decision memory (recent casts, cooldowns, novelty, chain flags). */
  aiMemory: AiMemory;
  /** Brain profile: 'full' = bosses/elites (intents + chains), 'basic' = simple enemies. */
  aiProfile: AiProfile;
  /** Last AI decision (best pattern + scores + intent/chain flags) — tests/debug. */
  lastDecision?: {
    patternId: string;
    score: number;
    ranked: Array<{ id: string; score: number }>;
    intent?: string;
    viaChain?: boolean;
  } | null;
  /** Last BACKGROUND-slot decision (same shape as lastDecision; debug/tests). */
  lastParallelDecision?: {
    patternId: string;
    score: number;
    ranked: Array<{ id: string; score: number }>;
    intent?: string;
    viaChain?: boolean;
  } | null;
  /**
   * Per-phase tempo multiplier applied to EVERY pattern's recoveryMs (content asks
   * for "pattern switching speeds up" in later phases). Missing phase → 1.
   */
  recoveryScaleByPhase: Partial<Record<PhaseId, number>>;
  phaseTriggers: PhaseTrigger[];
  defs: DefinitionSet;
}

export interface CreateBossControllerOptions {
  bossId: string;
  defs: DefinitionSet;
  /** Optional detached/restored actor; normally the actor is read from `world`. */
  actor?: Actor;
  /** Fixed internal event key for a phase-less elite. Defaults to phase_1. */
  fixedPhase?: PhaseId;
  /** Optional content-owned pattern allow-list for ordinary enemies/debug actors. */
  patternIds?: readonly string[];
  /** Roll and retain a random subset from the registered boss-pattern catalog. */
  patternPool?: 'boss';
  /** Number of patterns in the rolled subset; defaults to four. */
  patternCount?: number;
  phaseTriggers?: PhaseTrigger[];
  /** Per-phase recovery multiplier (e.g. { phase_3: 0.6 } = faster pattern switching). */
  recoveryScaleByPhase?: Partial<Record<PhaseId, number>>;
  /** Brain profile (default 'full'). */
  aiProfile?: AiProfile;
  /** Invulnerable phase-shift window on every transition (default 0 = disabled). */
  phaseTransitionMs?: number;
  /** Allow background (parallel) threats next to the main cast (default false). */
  parallelThreats?: boolean;
  /** Duplicate every 2nd main cast into the background slot (default false). */
  echoEverySecondCast?: boolean;
}

function rollBossPatternPool(world: World, defs: DefinitionSet, phase: PhaseId, count: number): string[] {
  const pool = defs.bossPatterns.all().filter((pattern) => pattern.phases.includes(phase));
  // Fisher–Yates uses the world RNG once at controller creation. The resulting
  // allow-list is then persistent controller state, not a per-tick shuffle.
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const next = world.rng.int(index + 1);
    [pool[index], pool[next]] = [pool[next], pool[index]];
  }
  return pool.slice(0, Math.max(1, count)).map((pattern) => pattern.id);
}

export function createBossController(world: World, opts: CreateBossControllerOptions): BossController {
  const boss = opts.actor ?? getActor(world, opts.bossId);
  if (boss.id !== opts.bossId) {
    throw new Error(`createBossController: actor '${boss.id}' does not match bossId '${opts.bossId}'`);
  }
  if (boss.kind !== 'boss' && boss.kind !== 'elite' && boss.kind !== 'enemy') {
    throw new Error(`createBossController: '${opts.bossId}' is not a boss/elite/enemy actor (kind=${boss.kind})`);
  }
  const phaseLess = boss.kind === 'elite' && boss.phase === undefined;
  if (boss.phase === undefined && !phaseLess) {
    if (boss.kind !== 'enemy') {
      throw new Error(`createBossController: boss '${opts.bossId}' must declare an explicit phase`);
    }
    // Ordinary enemies use one fixed internal phase. This keeps the existing
    // phase-gated combat event contract intact without giving them boss transitions.
    boss.phase = opts.fixedPhase ?? 'phase_1';
  }
  const initialPhase = boss.phase ?? opts.fixedPhase ?? 'phase_1';
  const patternIds = opts.patternIds
    ? [...opts.patternIds]
    : opts.patternPool === 'boss'
      ? rollBossPatternPool(world, opts.defs, initialPhase, opts.patternCount ?? 4)
      : null;
  if (patternIds) {
    for (const id of patternIds) {
      if (!opts.defs.bossPatterns.has(id)) {
        throw new Error(`createBossController: pattern '${id}' is not registered`);
      }
    }
  }
  return {
    bossId: opts.bossId,
    initialPhase,
    initialPos: { ...boss.pos },
    current: initialPhase,
    phaseLess,
    attack: null,
    backgroundAttack: null,
    parallelThreats: opts.parallelThreats ?? false,
    echoEverySecondCast: opts.echoEverySecondCast ?? false,
    recoveryCut: 1,
    punishHitCount: 0,
    punishWindowKey: null,
    punishStaggered: false,
    mainCastCount: 0,
    pendingPhase: null,
    phaseTransitionMs: opts.phaseTransitionMs ?? 0,
    transition: null,
    patternCursor: 0,
    patternIds,
    ...(opts.patternPool !== undefined ? { patternPool: opts.patternPool } : {}),
    ...(opts.patternCount !== undefined ? { patternCount: opts.patternCount } : {}),
    forceNextPattern: null,
    forceNextParallelPattern: null,
    lastPatternId: null,
    aiMemory: createAiMemory(),
    aiProfile: opts.aiProfile ?? 'full',
    lastDecision: null,
    lastParallelDecision: null,
    recoveryScaleByPhase: opts.recoveryScaleByPhase ? { ...opts.recoveryScaleByPhase } : {},
    phaseTriggers: opts.phaseTriggers ? [...opts.phaseTriggers] : [],
    defs: opts.defs,
  };
}

// ---------------------------------------------------------------------------
// Geometry: is a point inside a zone shape (relative to the attack origin)?
// ---------------------------------------------------------------------------

export function pointInZone(p: Vec2, origin: Vec2, zone: ZoneShape, bodyRadius = 0): boolean {
  const rot = zone.rotationDeg ?? 0;
  const a = (rot * Math.PI) / 180;
  const cs = Math.cos(a);
  const sn = Math.sin(a);
  // The zone's offset is expressed in the attack's LOCAL frame (before rotation), so
  // rotating the attack swings the whole zone around the origin (an aimed lane stays
  // anchored to the boss).
  const ox = zone.offset?.x ?? 0;
  const oy = zone.offset?.y ?? 0;
  const cx = origin.x + ox * cs - oy * sn;
  const cy = origin.y + ox * sn + oy * cs;
  const wx = p.x - cx;
  const wy = p.y - cy;
  // Point in the zone's local frame (inverse rotation).
  const dx = wx * cs + wy * sn;
  const dy = -wx * sn + wy * cs;
  switch (zone.shape) {
    case 'circle':
      return Math.hypot(dx, dy) <= zone.radius + bodyRadius;
    case 'aabb':
      return Math.abs(dx) <= zone.w / 2 + bodyRadius && Math.abs(dy) <= zone.h / 2 + bodyRadius;
    case 'cone': {
      const d = Math.hypot(dx, dy);
      if (d > zone.radius + bodyRadius) return false;
      if (d === 0) return true;
      let ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      while (ang > 180) ang -= 360;
      while (ang < -180) ang += 360;
      return Math.abs(ang) <= zone.angleDeg / 2 + (bodyRadius / Math.max(1, d)) * (180 / Math.PI);
    }
    case 'ring': {
      const d = Math.hypot(dx, dy);
      return d >= zone.innerRadius - bodyRadius && d <= zone.outerRadius + bodyRadius;
    }
    case 'line': {
      // Capsule: origin → (length, 0), half-width width/2. A non-zero body radius
      // preserves the legacy Perfect Dodge lane test (including its end caps).
      if (bodyRadius > 0) {
        return dx >= -bodyRadius && dx <= zone.length + bodyRadius && Math.abs(dy) <= zone.width / 2 + bodyRadius;
      }
      const x = Math.max(0, Math.min(zone.length, dx));
      return Math.hypot(dx - x, dy) <= zone.width / 2;
    }
    case 'cross': {
      // Plus sign centered on the zone center: bar along x OR bar along y.
      const hl = zone.length / 2 + bodyRadius;
      const hw = zone.width / 2 + bodyRadius;
      return (Math.abs(dy) <= hw && Math.abs(dx) <= hl) || (Math.abs(dx) <= hw && Math.abs(dy) <= hl);
    }
    case 'bar': {
      // One strip through the zone center along the local +x axis.
      return Math.abs(dx) <= zone.length / 2 + bodyRadius && Math.abs(dy) <= zone.width / 2 + bodyRadius;
    }
    default:
      return false;
  }
}

/**
 * The same zone with an extra aim rotation (the attack is aimed when it starts; the
 * pattern data stays untouched).
 */
export function aimedZone<T extends ZoneShape>(zone: T, aimDeg: number): T {
  if (aimDeg === 0) return zone;
  return { ...zone, rotationDeg: (zone.rotationDeg ?? 0) + aimDeg };
}

/**
 * Effective rotation of a zone after `elapsedMs` of its telegraph: static rotationDeg
 * plus the spin (spinDegPerSec, positive = clockwise in screen coords) plus the aim.
 */
export function zoneRotationAt(zone: ZoneShape, elapsedMs: number, aimDeg = 0): number {
  return (zone.rotationDeg ?? 0) + aimDeg + ((zone.spinDegPerSec ?? 0) * elapsedMs) / 1000;
}

/**
 * "In danger" = inside ANY danger area AND not protected by the beat's safe geometry.
 * Legacy beats use the union of safe segments (entering any one is enough). Composite
 * beats default to intersection: every static safe segment must contain the player.
 * Spawned safe circles remain independent refuges. Safety is pattern-specific, never a
 * permanent invulnerability zone. `aimDeg` rotates the whole attack.
 */
export function isInDanger(
  pos: Vec2,
  origin: Vec2,
  pattern: BossPatternDef,
  aimDeg = 0,
  beatIndex = 0,
  beatElapsedMs = 0,
  extraSafe: ZoneShape[] = [],
  bodyRadius = 0,
  resolvedBeat?: PatternBeat,
): boolean {
  // Internal combat paths already have the current beat. Reuse it instead of
  // normalizing the whole pattern again for every target and damage tick.
  let beat = resolvedBeat;
  if (!beat) {
    const beats = patternBeats(pattern);
    beat = beats[Math.max(0, Math.min(beats.length - 1, beatIndex))];
  }
  if (!beat) return false;
  const inDanger = beat.dangerAreas.some((area) => {
    const danger = { ...area, rotationDeg: zoneRotationAt(area, beatElapsedMs, aimDeg) };
    return pointInZone(pos, origin, danger, bodyRadius);
  });
  if (!inDanger) return false;

  const safeSegments = beat.safeSegments ?? [];
  if (safeSegments.length > 0) {
    const safeHits = safeSegments.map((safe) => {
      const safeZone = { ...safe, rotationDeg: zoneRotationAt(safe, beatElapsedMs, aimDeg) };
      return pointInZone(pos, origin, safeZone);
    });
    const protectedByStaticSafe =
      beat.safeMode === 'intersection' ? safeHits.every(Boolean) : safeHits.some(Boolean);
    if (protectedByStaticSafe) return false;
  }
  // Spawned safe zones (safeSpawn rule) live in the origin frame WITHOUT aim rotation
  // and are independent refuges, including on composite beats.
  for (const safe of extraSafe) {
    if (pointInZone(pos, origin, safe)) return false;
  }
  return true;
}

/**
 * Rotation time (ms) a beat uses at the given stage: charge-spin beats (default
 * `spinDuring: 'telegraph'`) rotate while charging and are frozen at the telegraph end
 * angle during the active window; persistent spinning zones (`spinDuring: 'active'`)
 * charge still and rotate LIVE through the whole active window.
 */
export function beatSpinElapsed(
  beat: PatternBeat,
  stage: 'telegraph' | 'active',
  stageElapsedMs: number,
): number {
  if (beat.spinDuring === 'active') return stage === 'active' ? stageElapsedMs : 0;
  return stage === 'active' ? beat.telegraphMs : stageElapsedMs;
}

/** Elapsed used for a hit check inside the active window (detonation / damage tick). */
function hitElapsed(beat: PatternBeat, elapsedInActive: number): number {
  return beatSpinElapsed(beat, 'active', elapsedInActive);
}

/**
 * Resolve a beat's `safeSpawn` rule into a world-anchored safe circle: the circle
 * spawns NEAR the first living player-team actor (distance in [minDist, maxDist]),
 * and only inside the intersection of the attack's danger circle around the origin
 * and the playfield bounds around the origin. Deterministic per world RNG.
 * Returns zones relative to `origin` (no aim rotation), or null.
 */
export function resolveSafeSpawn(
  world: World,
  origin: Vec2,
  beat: PatternBeat,
  boss?: Actor,
): ZoneShape[] | null {
  const rule: SafeSpawnRule | undefined = beat.safeSpawn;
  if (!rule) return null;
  let px = origin.x;
  let py = origin.y;
  let foundPlayer = false;
  const pursuit = boss ? tauntedLivingPlayer(world, boss) : null;
  if (pursuit) {
    px = pursuit.pos.x;
    py = pursuit.pos.y;
    foundPlayer = true;
  } else {
    for (const actor of world.actors.values()) {
      if (!actor.alive || actor.team !== 'player') continue;
      px = actor.pos.x;
      py = actor.pos.y;
      foundPlayer = true;
      break;
    }
  }
  if (!foundPlayer) return null;

  // Composite and non-circular footprints need a union-aware placement check. Keep
  // the original single-circle path below byte-for-byte compatible in behavior.
  if (beat.dangerAreas.length > 1 || beat.dangerArea.shape !== 'circle') {
    const hw = rule.bounds ? rule.bounds.w / 2 : Number.POSITIVE_INFINITY;
    const hh = rule.bounds ? rule.bounds.h / 2 : Number.POSITIVE_INFINITY;
    const fits = (cx: number, cy: number): boolean => {
      const rx = cx - origin.x;
      const ry = cy - origin.y;
      if (Math.abs(rx) + rule.radius > hw + 1e-9) return false;
      if (Math.abs(ry) + rule.radius > hh + 1e-9) return false;
      const dp = Math.hypot(cx - px, cy - py);
      if (dp < rule.minDist - 1e-9 || dp > rule.maxDist + 1e-9) return false;
      return beat.dangerAreas.some((area) => pointInZone({ x: cx, y: cy }, origin, area));
    };
    let cx = px;
    let cy = py;
    let ok = false;
    for (let i = 0; i < 96 && !ok; i++) {
      const ang = world.rng.range(0, Math.PI * 2);
      const d = world.rng.range(rule.minDist, rule.maxDist);
      const tx = px + Math.cos(ang) * d;
      const ty = py + Math.sin(ang) * d;
      if (fits(tx, ty)) {
        cx = tx;
        cy = ty;
        ok = true;
      }
    }
    // A deterministic fallback makes placement replayable even when random sampling
    // misses a narrow composite pocket.
    for (let ring = 0; ring < 4 && !ok; ring++) {
      const d = rule.minDist + ((rule.maxDist - rule.minDist) * ring) / 3;
      for (let i = 0; i < 32 && !ok; i++) {
        const ang = (i / 32) * Math.PI * 2;
        const tx = px + Math.cos(ang) * d;
        const ty = py + Math.sin(ang) * d;
        if (fits(tx, ty)) {
          cx = tx;
          cy = ty;
          ok = true;
        }
      }
    }
    if (!ok) return null;
    return [{ shape: 'circle', radius: rule.radius, offset: { x: cx - origin.x, y: cy - origin.y } }];
  }

  const dangerR = beat.dangerArea.shape === 'circle' ? beat.dangerArea.radius : undefined;
  const hw = rule.bounds ? rule.bounds.w / 2 : Number.POSITIVE_INFINITY;
  const hh = rule.bounds ? rule.bounds.h / 2 : Number.POSITIVE_INFINITY;
  const lim = dangerR !== undefined ? dangerR - rule.radius : Number.POSITIVE_INFINITY;

  const fits = (cx: number, cy: number): boolean => {
    const rx = cx - origin.x;
    const ry = cy - origin.y;
    if (Math.abs(rx) + rule.radius > hw + 1e-9) return false;
    if (Math.abs(ry) + rule.radius > hh + 1e-9) return false;
    if (Math.hypot(rx, ry) > lim + 1e-9) return false;
    const dp = Math.hypot(cx - px, cy - py);
    return dp >= rule.minDist - 1e-9 && dp <= rule.maxDist + 1e-9;
  };

  let cx = px;
  let cy = py;
  let ok = false;
  for (let i = 0; i < 96 && !ok; i++) {
    const ang = world.rng.range(0, Math.PI * 2);
    const d = world.rng.range(rule.minDist, rule.maxDist);
    const tx = px + Math.cos(ang) * d;
    const ty = py + Math.sin(ang) * d;
    if (fits(tx, ty)) {
      cx = tx;
      cy = ty;
      ok = true;
    }
  }
  if (!ok) {
    // Deterministic fallback: step from the player toward the origin (always inside
    // the danger circle), clamp into the bounds, pull inside the danger radius.
    const dx = origin.x - px;
    const dy = origin.y - py;
    const len = Math.hypot(dx, dy) || 1;
    cx = px + (dx / len) * rule.minDist;
    cy = py + (dy / len) * rule.minDist;
  }
  // Clamp: bounds (|| ≤ hw/hh − radius) then the danger circle (dist ≤ dangerR − radius).
  const bx = hw - rule.radius;
  const by = hh - rule.radius;
  cx = Math.max(origin.x - bx, Math.min(origin.x + bx, cx));
  cy = Math.max(origin.y - by, Math.min(origin.y + by, cy));
  if (dangerR !== undefined) {
    const rx = cx - origin.x;
    const ry = cy - origin.y;
    const d = Math.hypot(rx, ry);
    if (d > lim && d > 0) {
      cx = origin.x + (rx * lim) / d;
      cy = origin.y + (ry * lim) / d;
    }
  }
  return [{ shape: 'circle', radius: rule.radius, offset: { x: cx - origin.x, y: cy - origin.y } }];
}

/** Aim angle (degrees) from an origin toward the first living player-team actor. */
function aimAtFirstPlayer(world: World, origin: Vec2, boss?: Actor): number {
  const pursuit = boss ? tauntedLivingPlayer(world, boss) : null;
  if (pursuit) {
    return (Math.atan2(pursuit.pos.y - origin.y, pursuit.pos.x - origin.x) * 180) / Math.PI;
  }
  for (const actor of world.actors.values()) {
    if (!actor.alive || actor.team !== 'player') continue;
    return (Math.atan2(actor.pos.y - origin.y, actor.pos.x - origin.x) * 180) / Math.PI;
  }
  return 0;
}

/** Keep a boss's visible/gameplay facing on its hero even while it is rooted. */
function faceFirstPlayer(world: World, boss: Actor): void {
  const pursuit = tauntedLivingPlayer(world, boss);
  if (pursuit) {
    faceActor(boss, pursuit);
    return;
  }
  for (const actor of world.actors.values()) {
    if (!actor.alive || actor.team !== 'player') continue;
    faceActor(boss, actor);
    return;
  }
}

/**
 * Reset a boss fight to its starting state (used by arena triggers: leaving the arena
 * disengages the boss and restores it). Summon removals use the combat pipeline.
 */
export function resetBossFight(world: World, controller: BossController, pipeline: CombatPipeline): void {
  const boss = world.actors.get(controller.bossId);
  controller.current = controller.initialPhase;
  controller.attack = null;
  controller.backgroundAttack = null;
  controller.pendingPhase = null;
  controller.transition = null;
  controller.patternCursor = 0;
  controller.lastPatternId = null;
  controller.aiMemory = createAiMemory();
  controller.lastDecision = null;
  controller.lastParallelDecision = null;
  if (boss) {
    boss.hp = boss.maxHp;
    boss.pos = { ...controller.initialPos };
    invalidateActorGrid(world);
    boss.vel.x = 0;
    boss.vel.y = 0;
    boss.phase = controller.phaseLess ? undefined : controller.initialPhase;
    boss.invulnerable = false;
    if (boss.components.statuses?.some((status) => status.statusId === 'staggered')) {
      pipeline.resolveEvent(
        world,
        statusRemoveEvent({ sourceId: controller.bossId, targetId: boss.id, statusId: 'staggered' }),
      );
    }
    if (boss.components.abilities) {
      boss.components.abilities.cooldowns = {};
      delete boss.components.abilities.cast;
    }
    if (boss.components.enemyAI) {
      const fresh = createEnemyAiComponent();
      boss.components.enemyAI.summonWavesTriggered = 0;
      boss.components.enemyAI.pendingSummonDefIds = [];
      boss.components.enemyAI.abilityMemory = fresh.abilityMemory;
    }
  }
  // Summons and temporary geometry belong to the fight. Owner metadata makes
  // reset scoped: unrelated static/manual obstacles must survive a leash.
  clearSummons(world, pipeline, controller.bossId);
  clearEncounterAdds(world, controller.bossId);
  if (world.obstacles) {
    const kept = world.obstacles.filter((obstacle) => obstacle.ownerId !== controller.bossId);
    if (kept.length !== world.obstacles.length) world.obstacles = kept;
  }
  controller.mainCastCount = 0;
  controller.recoveryCut = 1;
  controller.punishHitCount = 0;
  controller.punishWindowKey = null;
  controller.punishStaggered = false;
  // Shared perception/flow knowledge belongs to the fight: forget it on reset.
  clearPerception(world);
  clearFlowField(world);
  // Active pulls (hooks) and knockbacks are cancelled too.
  clearPulls(world, controller.bossId);
  clearKnockbacks(world, controller.bossId);
}

export function patternOf(defs: DefinitionSet, patternId: string): BossPatternDef {
  return defs.bossPatterns.get(patternId);
}

// ---------------------------------------------------------------------------
// Phase transitions — explicit, no skipping, no duplicating, no cancelling a live
// attack state (deferred instead until the attack finishes).
// ---------------------------------------------------------------------------

export interface TransitionResult {
  ok: boolean;
  deferred?: boolean;
  reason?: string;
}

/**
 * Request a transition to `to`.
 * Rules:
 *  - only the NEXT explicit phase is allowed (no skipping, no going back);
 *  - transitioning to the current phase is rejected (no duplicate transitions);
 *  - if an attack state is in progress (telegraph/active/recovery), the transition is
 *    DEFERRED until the attack returns to idle — the attack state is neither skipped
 *    nor duplicated;
 *  - when idle, the transition applies immediately.
 */
export function requestPhaseTransition(
  world: World,
  controller: BossController,
  to: PhaseId,
  pipeline?: CombatPipeline,
): TransitionResult {
  if (controller.phaseLess) {
    return { ok: false, reason: 'phase-less elite controllers do not have boss phase transitions' };
  }
  if (to === controller.current) {
    return { ok: false, reason: `already in '${to}' (duplicate transition rejected)` };
  }
  const expected = nextPhase(controller.current);
  if (expected === null || to !== expected) {
    return { ok: false, reason: `cannot skip phases: only '${expected ?? 'none'}' is allowed from '${controller.current}'` };
  }
  if (controller.attack !== null || controller.backgroundAttack !== null || controller.transition !== null) {
    // Defer: the current attack or phase-shift window must complete first.
    controller.pendingPhase = to;
    return { ok: true, deferred: true, reason: `deferred until the current attack/transition completes` };
  }
  applyPhase(world, controller, to, pipeline);
  return { ok: true, deferred: false };
}

function applyPhase(world: World, controller: BossController, to: PhaseId, pipeline?: CombatPipeline): void {
  const from = controller.current;
  controller.current = to;
  controller.pendingPhase = null;
  const boss = world.actors.get(controller.bossId);
  if (!boss) return;
  boss.phase = to;
  // Phase shift clears active statuses and pending AI chains: the boss enters the
  // new phase with a clean state. When a pipeline is available, status removal goes
  // through the same statusRemove event path as gameplay cleanse.
  if (boss.components.statuses && boss.components.statuses.length > 0) {
    const ids = [...new Set(boss.components.statuses.map((st) => st.statusId))];
    if (pipeline) {
      for (const statusId of ids) {
        pipeline.resolveEvent(
          world,
          statusRemoveEvent({ sourceId: controller.bossId, targetId: boss.id, statusId }),
        );
      }
    } else {
      boss.components.statuses = [];
    }
  }
  dropPendingFollowUp(controller.aiMemory);
  if (controller.phaseTransitionMs > 0) {
    controller.transition = {
      from,
      to,
      remainingMs: controller.phaseTransitionMs,
      totalMs: controller.phaseTransitionMs,
    };
    boss.invulnerable = true;
  }
}

/** True while the boss is inside the invulnerable phase-shift window. */
export function isPhaseTransition(controller: BossController): boolean {
  return controller.transition !== null;
}

/** Is the boss currently inside its recovery/punish window (either slot)? */
export function isPunishWindow(controller: BossController): boolean {
  return (
    (controller.attack !== null && controller.attack.stage === 'recovery') ||
    (controller.backgroundAttack !== null && controller.backgroundAttack.stage === 'recovery')
  );
}

/** Current stage of the MAIN boss attack (or null when the main slot is idle). */
export function bossStage(controller: BossController): BossAttackStage | null {
  return controller.attack ? controller.attack.stage : null;
}

/**
 * All live attack states, main slot first (max 2: one main + one background).
 * Empty when the boss is idle (or inside a phase shift).
 */
export function activeAttacks(controller: BossController): BossAttackState[] {
  const out: BossAttackState[] = [];
  if (controller.attack !== null) out.push(controller.attack);
  if (controller.backgroundAttack !== null) out.push(controller.backgroundAttack);
  return out;
}

/** Execution attacks own the cast slots until their full recovery has finished. */
function isExecutionPattern(pattern: BossPatternDef): boolean {
  return patternBeats(pattern).some((beat) => beat.execution === true);
}

function isExecutionAttack(controller: BossController, state: BossAttackState | null): boolean {
  return state !== null && isExecutionPattern(patternOf(controller.defs, state.patternId));
}

// ---------------------------------------------------------------------------
// Tick — deterministic, consumes `dtMs` across stage boundaries
// ---------------------------------------------------------------------------

function patternsForPhase(controller: BossController, phase: PhaseId): BossPatternDef[] {
  // A phase-less elite deliberately shares the complete pattern catalog. The fixed
  // phase key is only an event-compatibility value, not a boss phase restriction.
  const patterns = controller.phaseLess
    ? controller.defs.bossPatterns.all()
    : controller.defs.bossPatterns.all().filter((p) => p.phases.includes(phase));
  if (controller.patternIds === null) return patterns;
  const allowed = new Set(controller.patternIds);
  return patterns.filter((pattern) => allowed.has(pattern.id));
}

/** Main-rotation pool for a phase: non-parallel patterns only. */
function mainPatternsForPhase(controller: BossController, phase: PhaseId): BossPatternDef[] {
  return patternsForPhase(controller, phase).filter((pt) => pt.parallel !== true);
}

/** Background pool for a phase: patterns flagged `parallel: true` only. */
function parallelPatternsForPhase(controller: BossController, phase: PhaseId): BossPatternDef[] {
  return patternsForPhase(controller, phase).filter((pt) => pt.parallel === true);
}

/**
 * Caster invulnerability: the boss is untouchable during an active phase-shift window,
 * and while the current beat declares `invulnerableWhileCasting` in telegraph or active
 * (NOT in recovery — the punish window stays open). All damage/execution paths respect it.
 */
function syncCasterInvulnerability(boss: Actor, controller: BossController): void {
  if (controller.transition !== null) {
    boss.invulnerable = true;
    return;
  }
  // Untouchable while ANY live beat (main or background) casts invulnerably in its
  // telegraph/active window; recovery beats never grant it (punish window stays open).
  let invulnerable = false;
  for (const state of [controller.attack, controller.backgroundAttack]) {
    if (state === null || state.stage === 'recovery') continue;
    const beats = patternBeats(patternOf(controller.defs, state.patternId));
    const beat = beats[Math.max(0, Math.min(beats.length - 1, state.stageIndex))];
    if (beat?.invulnerableWhileCasting === true) {
      invulnerable = true;
      break;
    }
  }
  boss.invulnerable = invulnerable;
}

/** Which attack slot a cast is started in (main rotation vs background threat). */
type AttackSlot = 'main' | 'parallel';

/**
 * Pick the next pattern for the current phase and slot: the AI DECIDES by the situation
 * (player distance, recent usage, adds) — see engine/sim/ai.ts. Deterministic: the
 * only randomness is a seeded jitter roll for tie-breaking. The decision is recorded
 * in the slot's readout (`lastDecision` / `lastParallelDecision`).
 */
function pickPattern(
  world: World,
  controller: BossController,
  candidates: BossPatternDef[],
  slot: AttackSlot,
  origin?: { x: number; y: number },
  excludeExecution = false,
): { pattern: BossPatternDef; viaChain: boolean } | null {
  const allowed = (pattern: BossPatternDef): boolean => !excludeExecution || !isExecutionPattern(pattern);
  const forced = slot === 'main' ? controller.forceNextPattern : controller.forceNextParallelPattern;
  if (forced !== null) {
    const found = candidates.find((c) => c.id === forced) ?? controller.defs.bossPatterns.tryGet(forced);
    // A debug/request hook is not a way around phase, slot or content allow-list
    // rules. In particular, ordinary enemies must not acquire boss-only patterns
    // by writing forceNextPattern directly.
    const inPool = found !== undefined && candidates.some((candidate) => candidate.id === found.id);
    if (found && inPool && allowed(found)) {
      if (slot === 'main') controller.forceNextPattern = null;
      else controller.forceNextParallelPattern = null;
      return { pattern: found, viaChain: false };
    }
    // Keep a forced execution pending while the other slot is busy. It can start
    // on a later tick without being consumed or silently replaced by another cast.
    if (found && inPool && !allowed(found)) return null;
    if (slot === 'main') controller.forceNextPattern = null;
    else controller.forceNextParallelPattern = null;
  }
  const boss = world.actors.get(controller.bossId);
  const at = origin ?? (boss ? boss.pos : { x: 0, y: 0 });
  // Adds owned by the boss (living summons) — the AI avoids stacking summons.
  let adds = countEncounterAdds(world, controller.bossId);
  if (world.summons) {
    for (const inst of world.summons.byId.values()) {
      if (inst.ownerId === controller.bossId) adds += 1;
    }
  }
  const sit = buildAiSituation(
    world,
    at,
    controller.aiMemory,
    adds,
    world.rng.next(),
    controller.current,
    world.actors.get(controller.bossId),
  );
  // The background slot has no "must act" obligation: patterns still on their AI
  // cooldown are skipped entirely (the slot idles until one is ready), instead of
  // the main rotation's ignore-all-gates fallback.
  let pool = candidates.filter(allowed);
  if (slot === 'parallel') {
    pool = pool.filter((c) => !onCooldown(c, sit));
  }
  if (pool.length === 0) return null;
  const decision = choosePattern(pool, sit, {
    profile: controller.aiProfile,
    lookup: (id) => controller.defs.bossPatterns.tryGet(id),
  });
  if (!decision) return { pattern: pool[world.rng.int(pool.length)], viaChain: false };
  const record = {
    patternId: decision.pattern.id,
    score: decision.score,
    ranked: decision.ranked,
    ...(decision.intent !== undefined ? { intent: decision.intent } : {}),
    ...(decision.viaChain === true ? { viaChain: true } : {}),
  };
  if (slot === 'main') controller.lastDecision = record;
  else controller.lastParallelDecision = record;
  return { pattern: decision.pattern, viaChain: decision.viaChain === true };
}

/**
 * Install one cast state in a slot: the bossAttack event flows through the
 * pipeline (phase-gated acceptance); a rejected or malformed cast installs
 * nothing. Returns true when the state was installed.
 */
function installCastState(
  world: World,
  controller: BossController,
  boss: Actor,
  pipeline: CombatPipeline,
  slot: AttackSlot,
  pattern: BossPatternDef,
): boolean {
  // Phase-less execution is exclusive with the other live slot. This also covers
  // echo duplication, which installs directly rather than through tryStartAttack.
  if (controller.phaseLess && isExecutionPattern(pattern)) {
    const other = slot === 'main' ? controller.backgroundAttack : controller.attack;
    if (other !== null) return false;
  }
  const res = pipeline.resolveEvent(
    world,
    bossAttackEvent({ sourceId: controller.bossId, patternId: pattern.id, phase: controller.current }),
  );
  if (!(res.kind === 'bossAttack' && res.accepted)) return false;
  if (patternBeats(pattern).length === 0) return false; // malformed pattern: stay idle
  const origin = { x: boss.pos.x, y: boss.pos.y };
  const state: BossAttackState = {
    patternId: pattern.id,
    stage: 'telegraph',
    stageElapsedMs: 0,
    origin,
    detonated: false,
    ticksDone: 0,
    spawnedSafe: null,
    activeMsRolled: null,
    aimDeg: pattern.aimAtPlayer ? aimAtFirstPlayer(world, origin, boss) : 0,
    stageIndex: 0,
  };
  if (slot === 'main') controller.attack = state;
  else controller.backgroundAttack = state;
  return true;
}

/**
 * Try to start a cast in the given slot (main rotation or background threat).
 * The bossAttack event flows through the pipeline (phase-gated acceptance); a
 * rejected or malformed cast starts nothing (memory is still updated, as before).
 * Returns the started pattern, or null when no cast was installed.
 */
function tryStartAttack(
  world: World,
  controller: BossController,
  boss: Actor,
  pipeline: CombatPipeline,
  slot: AttackSlot,
): BossPatternDef | null {
  const candidates =
    slot === 'main' ? mainPatternsForPhase(controller, controller.current) : parallelPatternsForPhase(controller, controller.current);
  if (candidates.length === 0) return null;
  const otherAttack = slot === 'main' ? controller.backgroundAttack : controller.attack;
  const picked = pickPattern(
    world,
    controller,
    candidates,
    slot,
    boss.pos,
    controller.phaseLess && otherAttack !== null,
  );
  if (!picked) return null; // background pool fully on cooldown: slot stays idle
  const { pattern, viaChain } = picked;
  if (slot === 'main') {
    controller.patternCursor += 1;
    controller.lastPatternId = pattern.id;
  }
  // A consumed chain plan is dropped before the new cast re-arms. If this step had
  // an explicit `next`, arm that continuation now (not when the whole chain started),
  // so its decision-scoped TTL starts at this cast. An explicit next wins over the
  // pattern's own followUp for this step; existing single-step content is unchanged.
  const chain = viaChain ? controller.aiMemory.pendingFollowUp?.next : undefined;
  if (viaChain) dropPendingFollowUp(controller.aiMemory);
  const opts = slot === 'parallel'
    ? { background: true, ...(chain !== undefined ? { chain } : {}) }
    : chain !== undefined
      ? { chain }
      : undefined;
  rememberCast(controller.aiMemory, pattern.id, world.timeMs, pattern.ai?.followUp, opts);
  return installCastState(world, controller, boss, pipeline, slot, pattern) ? pattern : null;
}

/**
 * True while the controlled actor carries a punish stun: an active status with
 * speedMult 0 and damageTakenMult > 1 (content-defined, e.g. a `staggered`
 * status). While staggered, tickBoss freezes both slots — the actor neither
 * casts nor recovers. Q8 scope: this applies to mobs and elites only; bosses
 * are immune to the punish stagger and never freeze through it.
 */
export function isBossStaggered(world: World, controller: BossController): boolean {
  const boss = world.actors.get(controller.bossId);
  if (!boss || boss.kind === 'boss') return false; // Q8: bosses are stagger-immune
  const statuses = boss?.components.statuses;
  if (!statuses) return false;
  return statuses.some(
    (st) => st.remainingMs > 0 && st.modifiers?.speedMult === 0 && (st.modifiers?.damageTakenMult ?? 1) > 1,
  );
}

/**
 * Advance ONE attack state by `dtMs` across stage boundaries (telegraph → active
 * per beat; recovery once after the last beat). Returns true when the attack is
 * finished (recovery elapsed or malformed pattern) and its slot must be cleared.
 * Leftover time in the finishing tick is discarded (the next cast starts on the
 * next tick), exactly as the single-slot machine behaved.
 */
function advanceAttack(
  world: World,
  controller: BossController,
  boss: Actor,
  state: BossAttackState,
  dtMs: number,
  pipeline: CombatPipeline,
): boolean {
  const pattern = patternOf(controller.defs, state.patternId);
  const beats = patternBeats(pattern);
  if (beats.length === 0) return true;

  let remaining = dtMs;
  while (remaining > 0) {
    const beat = beats[Math.max(0, Math.min(beats.length - 1, state.stageIndex))];
    const activeMs = state.activeMsRolled ?? beat.activeMs;
    const stageDuration =
      state.stage === 'telegraph'
        ? beat.telegraphMs
        : state.stage === 'active'
          ? activeMs
          : pattern.recoveryMs * (controller.recoveryScaleByPhase[controller.current] ?? 1) * controller.recoveryCut;

    // Aim tracking: while the telegraph runs (until the lock point), the aim keeps
    // following the first living player — the telegraph visibly sweeps after a
    // moving target, then locks for the final dodge window before the active hit.
    if (
      state.stage === 'telegraph' &&
      beat.aimTrackLockMs !== undefined &&
      state.stageElapsedMs < beat.telegraphMs - beat.aimTrackLockMs
    ) {
      state.aimDeg = aimAtFirstPlayer(world, state.origin, boss);
    }

    // Beat entry: resolve the random safe spawn once (first tick of the telegraph)
    // and roll the active-window duration (randomActiveMs → uniform [min, max]).
    if (state.stage === 'telegraph' && state.spawnedSafe === null) {
      state.spawnedSafe = resolveSafeSpawn(world, state.origin, beat, boss) ?? [];
      state.activeMsRolled =
        beat.randomActiveMs !== undefined
          ? world.rng.range(beat.randomActiveMs.min, beat.randomActiveMs.max)
          : beat.activeMs;
      // Summons (minions / deployables / hazards) appear when the telegraph starts.
      // 'forward' placements follow the beat aim (e.g. spikes along a charge lane).
      if (beat.summon && beat.summon.length > 0) {
        const summonAbilityId = beat.abilityId
          ?? (pattern.stages && pattern.stages.length > 0 ? `${pattern.id}:${state.stageIndex}` : pattern.id);
        spawnSummons(
          world,
          controller.defs,
          pipeline,
          state.origin,
          controller.bossId,
          beat.summon,
          state.aimDeg,
          { abilityId: summonAbilityId, summonCap: beat.summonCap },
        );
      }
      // Temporary walls (e.g. charge funnel walls): raised for the cast in the
      // aim frame, removed after their TTL or by the owner's leash reset.
      if (beat.tempWalls && beat.tempWalls.length > 0) {
        const a = (state.aimDeg * Math.PI) / 180;
        const cs = Math.cos(a);
        const sn = Math.sin(a);
        for (const w of beat.tempWalls) {
          const pt = (along: number, side: number): { x: number; y: number } => ({
            x: state.origin.x + along * cs - side * sn,
            y: state.origin.y + along * sn + side * cs,
          });
          spawnWallSegment(
            world,
            pt(w.along - w.length / 2, w.side),
            pt(w.along + w.length / 2, w.side),
            w.thickness,
            w.ttlMs,
            'temp_wall',
            controller.bossId,
          );
        }
      }
    }

    // Entering the active window triggers the detonation ONCE per beat — skipped for
    // persistent (ticking) zones: those damage on every tick through the whole window.
    if (state.stage === 'active' && !state.detonated) {
      if (beat.damageTickMs === undefined) {
        detonate(world, controller, boss, pattern, state, pipeline);
      }
      // Forced displacement (hook/drag): runs once at the active window on every
      // player-team actor inside the danger area, within maxRange, with LINE OF SIGHT
      // when the spec requires it (a wall between the caster and the target blocks it).
      if (beat.pull !== undefined) {
        applyBeatPull(world, controller, boss, pattern, state, beat, beat.pull);
      }
      state.detonated = true;
    }

    // Persistent damaging zones: tick damage inside the active window.
    if (state.stage === 'active' && beat.damageTickMs !== undefined) {
      const tickMs = beat.damageTickMs;
      const due = Math.min(
        Math.floor(state.stageElapsedMs / tickMs) + 1,
        Math.ceil(((state.activeMsRolled ?? beat.activeMs) / tickMs)),
      );
      while (state.ticksDone < due) {
        tickDamage(world, controller, boss, pattern, state, beat, pipeline, state.ticksDone * tickMs);
        state.ticksDone += 1;
      }
    }

    const timeToNext = stageDuration - state.stageElapsedMs;
    if (remaining < timeToNext) {
      state.stageElapsedMs += remaining;
      remaining = 0;
    } else {
      remaining -= timeToNext;
      state.stageElapsedMs = 0;
      if (state.stage === 'telegraph') {
        state.stage = 'active';
      } else if (state.stage === 'active') {
        if (state.stageIndex + 1 < beats.length) {
          // Next beat of the same pattern: a new telegraph starts right away.
          state.stageIndex += 1;
          state.stage = 'telegraph';
          state.detonated = false;
          state.ticksDone = 0;
          state.spawnedSafe = null;
        } else {
          state.stage = 'recovery';
          // Stagger (Q8): the cut applies to THIS recovery; reset for the next.
          controller.recoveryCut = 1;
        }
      } else {
        // Recovery complete → idle. Attack state is fully consumed (no duplication).
        return true;
      }
    }
  }
  return false;
}

function syncBossCastMarker(boss: Actor, controller: BossController): void {
  const active = [controller.attack, controller.backgroundAttack]
    .find((attack) => attack !== null && attack.stage !== 'recovery');
  syncPatternCastState(boss, active?.patternId, active !== undefined);
}

function shiftPausedBossCooldownsOnce(boss: Actor, controller: BossController, nowMs: number): void {
  const state = boss.components.castControl;
  if (!state || !castPaused(boss, nowMs) || state.pauseCooldownShifted) return;
  const duration = state.pauseDurationMs ?? Math.max(0, (state.pauseUntilMs ?? nowMs) - nowMs);
  for (const id of Object.keys(controller.aiMemory.lastCastAtMs)) {
    controller.aiMemory.lastCastAtMs[id] += duration;
  }
  state.pauseCooldownShifted = true;
}

/**
 * Advance the boss controller by `dtMs`.
 * Order inside one tick: phase triggers → apply pending transition (only when BOTH
 * slots are idle) → start casts (main, then background when parallel threats are on)
 * → advance each live attack by the full `dtMs` in parallel time (main first).
 * At most 2 attacks are live at once: one main cast + one background cast. All
 * damage/execution goes through the pipeline (single combat-event path).
 */
export function tickBoss(world: World, controller: BossController, dtMs: number, pipeline: CombatPipeline): void {
  pruneExpiredObstacles(world);
  const boss = world.actors.get(controller.bossId);
  if (!boss || !isAlive(boss)) {
    controller.attack = null;
    controller.backgroundAttack = null;
    if (boss && boss.invulnerable) boss.invulnerable = false;
    return;
  }
  faceFirstPlayer(world, boss);
  syncBossCastMarker(boss, controller);
  const nowMs = world.timeMs;
  if (castPaused(boss, nowMs)) {
    shiftPausedBossCooldownsOnce(boss, controller, nowMs);
    syncBossCastMarker(boss, controller);
    return;
  }
  if (castInterrupted(boss, nowMs)) {
    controller.attack = null;
    controller.backgroundAttack = null;
    boss.invulnerable = false;
    syncBossCastMarker(boss, controller);
    return;
  }
  const feared = castFeared(boss, nowMs);
  const hasLiveCast = [controller.attack, controller.backgroundAttack]
    .some((attack) => attack !== null && attack.stage !== 'recovery');
  // Fear prevents new patterns but lets an already-active telegraph finish.
  if (feared && !hasLiveCast) {
    syncBossCastMarker(boss, controller);
    return;
  }
  const canStartCast = !feared;

  // 0a. Punish stun (Q8 stagger, mobs/elites only — bosses are immune): freeze the
  //     current recovery slots while the status ticks. They are NOT discarded; the
  //     shortened recovery resumes after the stun, preserving the punish-window
  //     state and save/load continuity.
  if (isBossStaggered(world, controller)) {
    boss.invulnerable = false;
    return;
  }

  // 0. Chain sampler: remember whether the player was unable to move at ANY moment
  //    since the last cast (freeze/stun) — `onlyIfFrozen` follow-ups read this; an
  //    armed plan also samples its own frozen flag while it waits.
  samplePlanFrozen(world, controller.aiMemory);
  if (!controller.aiMemory.frozenSinceLastCast) {
    for (const a of world.actors.values()) {
      if (!a.alive || a.team !== 'player') continue;
      if (speedMultiplier(a) === 0) controller.aiMemory.frozenSinceLastCast = true;
      break;
    }
  }

  // 0b. Active phase-shift window: the boss is invulnerable, has no attack state and
  //     cannot start a new pattern until the window elapses.
  if (controller.transition !== null) {
    const used = Math.min(dtMs, controller.transition.remainingMs);
    controller.transition.remainingMs -= used;
    dtMs -= used;
    if (controller.transition.remainingMs > 0) {
      boss.invulnerable = true;
      return;
    }
    controller.transition = null;
    boss.invulnerable = false;
    if (dtMs <= 0) return;
  }

  // 1. Content-provided phase triggers (hp-based), expressed as explicit transition requests.
  for (const trig of controller.phaseTriggers) {
    if (trig.to === controller.current) continue;
    if (boss.hp <= trig.hpBelow * boss.maxHp) {
      requestPhaseTransition(world, controller, trig.to, pipeline);
    }
  }

  // 2. Apply a deferred transition (both slots idle), then start casts in free slots.
  //    A phase shift just started by step 1 (or by the apply) blocks all starts.
  //    Recovery is a shared repositioning window: do not let the other slot start a
  //    new cast here and immediately root the boss again. Existing parallel casts
  //    still finish normally; only new cast starts wait for recovery to end.
  if (controller.transition !== null) return;
  if (
    controller.pendingPhase !== null &&
    controller.attack === null &&
    controller.backgroundAttack === null
  ) {
    applyPhase(world, controller, controller.pendingPhase, pipeline);
    if (controller.transition !== null) return;
  }
  // A phase-less elite already committed to an execution (e.g. nova) cannot
  // interrupt its refuge with a different telegraph. The legacy boss retains its
  // documented independent main/background scheduling.
  const executionCast = controller.phaseLess && (
    isExecutionAttack(controller, controller.attack)
    || isExecutionAttack(controller, controller.backgroundAttack)
  );
  const recoveryWindow = isPunishWindow(controller);
  if (canStartCast && !executionCast && !recoveryWindow && controller.attack === null && controller.pendingPhase === null) {
    const started = tryStartAttack(world, controller, boss, pipeline, 'main');
    if (started) {
      controller.mainCastCount += 1;
      // Echo modifier: every 2nd successful main cast is duplicated into the
      // background slot (same pattern, fresh aim; no extra AI memory/cursor).
      if (
        controller.echoEverySecondCast &&
        controller.mainCastCount % 2 === 0 &&
        controller.backgroundAttack === null
      ) {
        installCastState(world, controller, boss, pipeline, 'parallel', started);
      }
    }
  }
  const executionStartedThisTick = controller.phaseLess && isExecutionAttack(controller, controller.attack);
  if (canStartCast && !executionCast && !executionStartedThisTick && !recoveryWindow && controller.parallelThreats && controller.backgroundAttack === null && controller.pendingPhase === null) {
    tryStartAttack(world, controller, boss, pipeline, 'parallel');
  }

  // 3. Advance each live attack across stage boundaries within this tick. Both slots
  //    consume the full dtMs (parallel time); a cast started this tick advances too.
  if (controller.attack !== null) {
    if (advanceAttack(world, controller, boss, controller.attack, dtMs, pipeline)) controller.attack = null;
  }
  if (controller.backgroundAttack !== null) {
    if (advanceAttack(world, controller, boss, controller.backgroundAttack, dtMs, pipeline)) {
      controller.backgroundAttack = null;
    }
  }
  syncCasterInvulnerability(boss, controller);
  syncBossCastMarker(boss, controller);
  if (!isPunishWindow(controller)) {
    controller.recoveryCut = 1;
    controller.punishHitCount = 0;
    controller.punishWindowKey = null;
    controller.punishStaggered = false;
  }
}

/**
 * Apply a beat's `pull` spec on the active window: every living player-team actor
 * inside the danger area (aimed/rotated like the damage check) within `maxRange` of
 * the caster is dragged toward it. With `requireLineOfSight !== false` a blocking
 * obstacle on the caster→target segment protects the target. Returns true if any
 * target was actually pulled (drives the controller's chain flag).
 */
function applyBeatPull(
  world: World,
  controller: BossController,
  boss: Actor,
  pattern: BossPatternDef,
  state: BossAttackState,
  beat: PatternBeat,
  pull: PullSpec,
): boolean {
  const elapsed = hitElapsed(beat, 0);
  const extraSafe = state.spawnedSafe ?? [];
  let pulled = false;
  for (const actor of world.actors.values()) {
    if (!actor.alive || actor.team !== 'player') continue;
    if (!isInDanger(actor.pos, state.origin, pattern, state.aimDeg, state.stageIndex, elapsed, extraSafe, 0, beat)) continue;
    if (dist(actor.pos, state.origin) > pull.maxRange + 1e-9) continue;
    if (pull.requireLineOfSight !== false && segmentBlocked(world.obstacles, state.origin, actor.pos, 0)) continue;
    const st = applyPull(world, {
      sourceId: controller.bossId,
      targetId: actor.id,
      stopDistance: pull.stopDistance,
      pullMs: pull.pullMs,
    });
    if (st) pulled = true;
  }
  if (pulled) controller.aiMemory.pulledLastCast = true;
  return pulled;
}

/** Q9: abilities can opt into cover-aware boss hits. The cast origin is the anchor. */
function bossHitHasLineOfSight(
  world: World,
  ability: AbilityDef,
  origin: Vec2,
  target: Actor,
): boolean {
  return ability.requireLineOfSight !== true || !segmentBlocked(world.obstacles, origin, target.pos, 0);
}

/**
 * Active-window detonation: every living actor on the player team standing in the
 * danger area is affected. Execution (if the pattern opts in) is a SEPARATE effect
 * routed through the `execute` event; ordinary hits go through the `damage` event.
 * Escaped targets (outside the zone) receive nothing.
 */
function detonate(
  world: World,
  controller: BossController,
  boss: Actor,
  pattern: BossPatternDef,
  state: BossAttackState,
  pipeline: CombatPipeline,
): void {
  const beats = patternBeats(pattern);
  const beat = beats[Math.max(0, Math.min(beats.length - 1, state.stageIndex))];
  if (!beat) return;
  const extraSafe = state.spawnedSafe ?? [];
  const elapsed = hitElapsed(beat, 0);

  if (beat.execution) {
    for (const actor of world.actors.values()) {
      if (!actor.alive || actor.team !== 'player') continue;
      const inDanger = isInDanger(actor.pos, state.origin, pattern, state.aimDeg, state.stageIndex, elapsed, extraSafe, 0, beat);
      // Q9 execution is cover-aware as well as ordinary opt-in boss damage. A
      // blocking obstacle between the cast origin and the target prevents the hit;
      // execution remains a separate event and is never converted to damage.
      const blocked = segmentBlocked(world.obstacles, state.origin, actor.pos, 0);
      if (!inDanger || blocked) {
        pipeline.onEnemyMiss?.(world, pipeline, boss, actor);
        continue;
      }
      // The execute event carries the full context; the pipeline re-validates it
      // (boss/elite source, phase match for phased actors, inDangerZone flag).
      pipeline.resolveEvent(
        world,
        executeEvent({
          sourceId: controller.bossId,
          targetId: actor.id,
          patternId: pattern.id,
          phase: controller.current,
          inDangerZone: inDanger,
          abilityId: beat.abilityId,
        }),
      );
    }
    return;
  }

  if (beat.abilityId === undefined) return;
  const ability = controller.defs.abilities.get(beat.abilityId);
  for (const actor of world.actors.values()) {
    if (!actor.alive || actor.team !== 'player') continue;
    if (!isInDanger(actor.pos, state.origin, pattern, state.aimDeg, state.stageIndex, elapsed, extraSafe, 0, beat)
      || !bossHitHasLineOfSight(world, ability, state.origin, actor)) {
      pipeline.onEnemyMiss?.(world, pipeline, boss, actor);
      continue;
    }
    pipeline.resolveEvent(
      world,
      damageEvent({
        sourceId: controller.bossId,
        targetId: actor.id,
        damageType: ability.damageType,
        element: ability.element,
        amount: ability.baseAmount,
        abilityId: ability.id,
      }),
    );
  }
}

/**
 * One damage tick of a PERSISTENT zone (beats with `damageTickMs`): every living
 * player-team actor standing in the danger area (and not in a safe segment / the
 * spawned safe circle) at `elapsedInActive` ms into the active window is hit.
 */
function tickDamage(
  world: World,
  controller: BossController,
  boss: Actor,
  pattern: BossPatternDef,
  state: BossAttackState,
  beat: PatternBeat,
  pipeline: CombatPipeline,
  elapsedInActive: number,
): void {
  if (beat.execution) return; // execution beats are resolved once at detonation
  if (beat.abilityId === undefined) return;
  const ability = controller.defs.abilities.get(beat.abilityId);
  const elapsed = hitElapsed(beat, elapsedInActive);
  const extraSafe = state.spawnedSafe ?? [];
  for (const actor of world.actors.values()) {
    if (!actor.alive || actor.team !== 'player') continue;
    if (!isInDanger(actor.pos, state.origin, pattern, state.aimDeg, state.stageIndex, elapsed, extraSafe, 0, beat)) continue;
    if (!bossHitHasLineOfSight(world, ability, state.origin, actor)) continue;
    pipeline.resolveEvent(
      world,
      damageEvent({
        sourceId: controller.bossId,
        targetId: actor.id,
        damageType: ability.damageType,
        element: ability.element,
        amount: ability.baseAmount,
        abilityId: ability.id,
      }),
    );
  }
}
