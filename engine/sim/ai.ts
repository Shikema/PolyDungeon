// engine/sim/ai.ts
// Boss / elite / mob DECISION ENGINE — "what to cast" from the situation, not dice.
//
// The engine is a pure, deterministic function over a situation snapshot. The owner
// (a boss controller, a future enemy controller) keeps the memory and feeds it in.
//
// Two profiles share one scoring core:
//   - 'basic' (regular enemies): pool = phase/loop-legal patterns; score = weight ×
//     distance fit + situational bonuses − anti-spam − cooldowns. No chains, no intents.
//   - 'full'  (bosses / elites): adds INTENTS (what the fight needs right now), intent
//     affinities on patterns, and FOLLOW-UP CHAINS (hook → cleave, totem → nova, …).
//
// Decision pipeline for one pick (full profile):
//   1) CHAIN: was the previous cast a plan step whose conditions are met now
//      (target was pulled / is disabled)? → play the planned answer if legal + ready.
//   2) INTENTS: score what the fight needs from the situation: engage (player close),
//      zone (player far), summon (arena empty), exploit (player frozen), hook (player
//      out of reach but visible), ultimate (late phase).
//   3) SCORE: every legal candidate = base (weight × range fit + bonuses + penalties)
//      + Σ intent × affinity, all shaped by anti-spam, novelty, pull-feasibility and a
//      deterministic jitter. Cooldown-gated patterns score 0.
//   4) Pick the best; if everything is gated, ignore gates (the actor must act).
//
// Everything is deterministic: the only randomness is the seeded `jitter` roll passed
// in by the owner (plus a fixed per-pattern hash that breaks ties).

import type { BossPatternDef, AiFollowUp } from '../core/definitions.js';
import type { PhaseId } from '../core/types.js';
import type { World } from './world.js';
import type { Actor } from './actor.js';
import { dist } from '../core/math.js';
import { speedMultiplier } from '../core/status.js';
import { segmentBlocked } from './collision.js';
import { isDodgeActive } from './dodge.js';
import { tauntedLivingPlayer } from './targeting.js';

// ---------------------------------------------------------------------------
// Profiles & memory
// ---------------------------------------------------------------------------

export type AiProfile = 'basic' | 'full';

/** A plan armed by a cast, waiting for its condition to ripen (decision chain step). */
export interface PendingFollowUp {
  patternId: string;
  fromPatternId: string;
  onlyIfPulled: boolean;
  onlyIfFrozen: boolean;
  /** World time at which the plan is stale; null = decision-scoped (next decision only). */
  expiresAtMs: number | null;
  /** castsTotal when the plan was armed (decision-scoped plans check this). */
  armedAtCast: number;
  /** Set when the player was disabled at ANY moment while this plan was armed. */
  sawFrozen: boolean;
  /** Explicit continuation, armed only after this step is consumed. */
  next?: AiFollowUp;
}

/** Owner-side memory of the decision engine (mutated by rememberCast only). */
export interface AiMemory {
  /** Pattern ids used during the last few picks (most recent last). */
  recentPatternIds: string[];
  /** Previous pattern id (null on the first cast). */
  lastPatternId: string | null;
  /** Pattern id → world time of its last cast (absent = never cast). */
  lastCastAtMs: Record<string, number>;
  /** Pattern id → decisions since its last cast (novelty). */
  castsSince: Record<string, number>;
  /** Did the LAST cast's forced displacement catch someone (drives `onlyIfPulled`). */
  pulledLastCast: boolean;
  /** Was the player unable to move at ANY moment since the last cast (drives `onlyIfFrozen`). */
  frozenSinceLastCast: boolean;
  /** Total casts made (handy for tests/tuning). */
  castsTotal: number;
  /** The armed chain plan (null = none). Survives unrelated casts until its TTL. */
  pendingFollowUp: PendingFollowUp | null;
}

export function createAiMemory(): AiMemory {
  return {
    recentPatternIds: [],
    lastPatternId: null,
    lastCastAtMs: {},
    castsSince: {},
    pulledLastCast: false,
    frozenSinceLastCast: false,
    castsTotal: 0,
    pendingFollowUp: null,
  };
}

/** Default window of recent patterns that count as "used recently". */
export const AI_RECENT_WINDOW = 4;
/** Novelty bonus per skipped decision (capped). */
export const AI_NOVELTY_PER_PICK = 0.12;
export const AI_NOVELTY_CAP = 6;
/** Hook intent band (world units): just beyond melee reach, inside a typical hook reach. */
export const AI_HOOK_MIN_DIST = 4;
export const AI_HOOK_MAX_DIST = 16;

/** Copy a follow-up definition, including its optional continuation, for memory ownership. */
function cloneFollowUp(followUp: AiFollowUp): AiFollowUp {
  const copy: AiFollowUp = { patternId: followUp.patternId };
  if (followUp.onlyIfPulled !== undefined) copy.onlyIfPulled = followUp.onlyIfPulled;
  if (followUp.onlyIfFrozen !== undefined) copy.onlyIfFrozen = followUp.onlyIfFrozen;
  if (followUp.ttlMs !== undefined) copy.ttlMs = followUp.ttlMs;
  if (followUp.next !== undefined) copy.next = cloneFollowUp(followUp.next);
  return copy;
}

function clonePendingFollowUp(pending: PendingFollowUp): PendingFollowUp {
  return {
    ...pending,
    ...(pending.next !== undefined ? { next: cloneFollowUp(pending.next) } : {}),
  };
}

function armFollowUp(mem: AiMemory, patternId: string, timeMs: number, followUp: AiFollowUp): void {
  mem.pendingFollowUp = {
    patternId: followUp.patternId,
    fromPatternId: patternId,
    onlyIfPulled: followUp.onlyIfPulled === true,
    onlyIfFrozen: followUp.onlyIfFrozen === true,
    expiresAtMs: followUp.ttlMs !== undefined ? timeMs + followUp.ttlMs : null,
    armedAtCast: mem.castsTotal,
    sawFrozen: false,
    ...(followUp.next !== undefined ? { next: cloneFollowUp(followUp.next) } : {}),
  };
}

/**
 * Update the memory after `patternId` was picked (mutates `mem`).
 * `followUp` (the chosen pattern's chain plan) ARMS a plan with the given TTL; a plan
 * that is TTL-less is decision-scoped (valid only for the immediately next decision).
 * A plan whose TTL has not expired survives unrelated casts — that is what lets a
 * slow condition (a totem stacking a freeze) ripen into its planned answer.
 * `opts.chain` is the explicit `next` continuation after a viaChain step was consumed;
 * it takes precedence over the cast pattern's own follow-up for this arming operation.
 */
export function rememberCast(
  mem: AiMemory,
  patternId: string,
  timeMs: number,
  followUp?: AiFollowUp,
  opts?: { background?: boolean; chain?: AiFollowUp },
): void {
  // Background casts (parallel threats) share cooldowns/recency with the main
  // rotation, but must not disturb the MAIN chain bookkeeping: lastPatternId,
  // pulled/frozen flags and castsTotal drive decision-scoped follow-ups, which a
  // background cast interleaved between the main casts would otherwise invalidate.
  // A background cast's own followUp still arms a plan (read by the next main pick).
  const background = opts?.background === true;
  if (!background) mem.lastPatternId = patternId;
  mem.recentPatternIds.push(patternId);
  if (mem.recentPatternIds.length > AI_RECENT_WINDOW) mem.recentPatternIds.shift();
  mem.lastCastAtMs[patternId] = timeMs;
  for (const id of Object.keys(mem.castsSince)) mem.castsSince[id] = (mem.castsSince[id] ?? 0) + 1;
  mem.castsSince[patternId] = 0;
  if (!background) {
    mem.pulledLastCast = false; // a fresh cast has not pulled anyone yet
    mem.frozenSinceLastCast = false;
    mem.castsTotal += 1;
  }
  const armedFollowUp = opts?.chain ?? followUp;
  if (armedFollowUp) armFollowUp(mem, patternId, timeMs, armedFollowUp);
}

/**
 * Sample the player's disabled state for every armed plan (call once per owner tick):
 * a plan with `onlyIfFrozen` becomes ripe if the player is unable to move at ANY moment
 * while the plan is armed — even if it expires again before the next decision.
 */
export function samplePlanFrozen(world: World, mem: AiMemory): void {
  if (!mem.pendingFollowUp) return;
  if (mem.pendingFollowUp.sawFrozen) return;
  for (const a of world.actors.values()) {
    if (!a.alive || a.team !== 'player') continue;
    if (speedMultiplier(a) === 0) mem.pendingFollowUp.sawFrozen = true;
    break;
  }
}

/** Drop a stale pending plan (decision-scoped plan that missed its window). */
export function dropPendingFollowUp(mem: AiMemory): void {
  mem.pendingFollowUp = null;
}

// ---------------------------------------------------------------------------
// Situation snapshot
// ---------------------------------------------------------------------------

export interface AiSituation {
  /** Distance from the caster to the first living player-team actor. */
  playerDist: number;
  /** True when a blocking obstacle sits on the segment caster → player. */
  losBlocked: boolean;
  /** True when the player cannot move right now (frozen / stunned). */
  playerDisabled: boolean;
  /** Current hero actions and resources, optional for legacy pure snapshots. */
  playerDodging?: boolean;
  playerCasting?: boolean;
  playerMoving?: boolean;
  playerHpFraction?: number;
  bossHpFraction?: number;
  /** Opt-in tactical layer for enemyKit/hybrid controllers; legacy profiles stay unchanged. */
  situationalAI?: boolean;
  /** Explicit phase (drives the `ultimate` intent). */
  phase: PhaseId;
  /** Living adds owned by the caster (summons of any kind). */
  adds: number;
  lastPatternId: string | null;
  recentPatternIds: string[];
  timeMs: number;
  lastCastAtMs: Readonly<Record<string, number>>;
  castsSince: Readonly<Record<string, number>>;
  pulledLastCast: boolean;
  /** True when the player was disabled at any moment since the last cast. */
  frozenSinceLastCast: boolean;
  /** The armed chain plan (see AiMemory.pendingFollowUp). */
  pendingFollowUp: PendingFollowUp | null;
  /** Total casts so far (decision-scoped plans compare this). */
  castsTotal: number;
  /** Deterministic situation roll in [0, 1) (from the seeded owner RNG). */
  jitter: number;
}

/**
 * Build the situation snapshot (pure). Reads the world: first living player (distance
 * + visibility + whether it can move), the owner's adds, and the memory copy.
 */
export function buildAiSituation(
  world: World,
  origin: { x: number; y: number },
  mem: AiMemory,
  adds: number,
  jitter: number,
  phase: PhaseId = 'phase_1',
  caster?: Actor,
): AiSituation {
  let playerDist = Number.POSITIVE_INFINITY;
  let losBlocked = false;
  let playerDisabled = false;
  let playerDodging = false;
  let playerCasting = false;
  let playerMoving = false;
  let playerHpFraction: number | undefined;
  const pursuit = caster ? tauntedLivingPlayer(world, caster) : null;
  for (const actor of world.actors.values()) {
    if (!actor.alive || actor.team !== 'player') continue;
    if (pursuit && actor.id !== pursuit.id) continue;
    playerDist = dist(actor.pos, origin);
    losBlocked = segmentBlocked(world.obstacles, origin, actor.pos, 0);
    playerDisabled = speedMultiplier(actor) === 0;
    playerDodging = isDodgeActive(actor, world.timeMs);
    playerCasting = actor.components.abilities?.cast !== undefined;
    playerMoving = Math.hypot(actor.vel.x, actor.vel.y) > 0.05;
    playerHpFraction = actor.hp / Math.max(1, actor.maxHp);
    break;
  }
  if (!Number.isFinite(playerDist)) playerDist = 0;
  return {
    playerDist,
    losBlocked,
    playerDisabled,
    playerDodging,
    playerCasting,
    playerMoving,
    playerHpFraction,
    bossHpFraction: caster ? caster.hp / Math.max(1, caster.maxHp) : undefined,
    situationalAI: caster?.components.enemyAI !== undefined,
    phase,
    adds,
    lastPatternId: mem.lastPatternId,
    recentPatternIds: [...mem.recentPatternIds],
    timeMs: world.timeMs,
    lastCastAtMs: { ...mem.lastCastAtMs },
    castsSince: { ...mem.castsSince },
    pulledLastCast: mem.pulledLastCast,
    frozenSinceLastCast: mem.frozenSinceLastCast,
    pendingFollowUp: mem.pendingFollowUp ? clonePendingFollowUp(mem.pendingFollowUp) : null,
    castsTotal: mem.castsTotal,
    jitter,
  };
}

// ---------------------------------------------------------------------------
// Intents — "what does the fight need right now?"
// ---------------------------------------------------------------------------

export type { AiIntentId } from '../core/definitions.js';
import type { AiIntentId } from '../core/definitions.js';

export interface AiIntent {
  id: AiIntentId;
  /** 0..1 urgency; 0 intents are omitted. */
  score: number;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/**
 * Score the current intents from the situation (pure, full profile only):
 *   engage   — player is in melee range  (1 near, 0 from 12 out)
 *   zone     — player is far             (0 until 6, 1 from 14 out)
 *   summon   — the arena is empty        (0.9 when no adds alive)
 *   exploit  — the player cannot move    (1 when frozen/stunned)
 *   hook     — player out of melee reach, visible, inside hook reach
 *   ultimate — the boss is in phase_3
 */
export function evaluateIntents(sit: AiSituation): AiIntent[] {
  if (sit.situationalAI !== true) return evaluateBaseIntents(sit);
  const heroLow = (sit.playerHpFraction ?? 1) <= 0.35;
  const heroBusy = sit.playerCasting === true;
  const heroMoving = sit.playerMoving === true;
  const heroDodging = sit.playerDodging === true;
  const intent: AiIntent[] = [];
  const score = (id: AiIntentId, value: number): void => {
    const bounded = clamp01(value);
    if (bounded > 0) intent.push({ id, score: bounded });
  };
  // Situational answers are explicit intents. Pattern selection consumes these
  // through intentsForPatterns; existing generic profiles keep their old path.
  score('interrupt', heroBusy ? (sit.playerDisabled ? 1 : 0.72) : 0);
  score('punish', sit.playerDisabled || heroBusy ? 0.9 : heroMoving ? 0.45 : 0.12);
  score('burst', heroLow ? 1 : bossLow(sit) ? 0.2 : 0.35);
  score('survive', heroDodging ? 0.45 : (sit.bossHpFraction ?? 1) <= 0.35 ? 0.9 : 0.1);
  // A moving target favours tracking/projectile pressure, while a dodging hero
  // favours mobility to stay ahead of the telegraph rather than repeating it.
  score('reposition', Math.max(
    sit.playerDist < 2.2 || heroMoving ? 0.55 : 0,
    heroDodging ? 0.8 : 0,
  ));
  return [...intent, ...evaluateBaseIntents(sit)];
}

function bossLow(sit: AiSituation): boolean {
  return (sit.bossHpFraction ?? 1) <= 0.4;
}

function evaluateBaseIntents(sit: AiSituation): AiIntent[] {
  const intent: AiIntent[] = [];
  const d = sit.playerDist;
  const out: AiIntent[] = [
    { id: 'engage', score: clamp01(1 - (d - 3) / 6) },
    { id: 'zone', score: clamp01((d - 5) / 8) },
    { id: 'summon', score: sit.adds === 0 ? 0.9 : 0 },
    { id: 'exploit', score: sit.playerDisabled ? 1 : 0 },
    { id: 'hook', score: !sit.losBlocked && d > AI_HOOK_MIN_DIST && d <= AI_HOOK_MAX_DIST ? 0.8 : 0 },
    { id: 'ultimate', score: sit.phase === 'phase_3' ? 0.7 : 0 },
  ];
  return out.filter((i) => i.score > 0);
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** Deterministic per-pattern hash in [0, 1) — breaks ties without global RNG order. */
function patternHash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/** Distance term: inside [min, max] → 1; outside → decays with the gap (never < 0). */
function rangeScore(range: { min?: number; max?: number } | undefined, d: number): number {
  if (!range) return 1;
  const min = range.min ?? 0;
  const max = range.max ?? Number.POSITIVE_INFINITY;
  if (d < min) return Math.max(0, 1 - (min - d) / Math.max(1, min));
  if (d > max) return Math.max(0, 1 - (d - max) / Math.max(1, max));
  return 1;
}

/** True when the pattern is still on its AI cooldown for this situation. */
export function onCooldown(pattern: BossPatternDef, sit: AiSituation): boolean {
  const cd = pattern.ai?.cooldownMs ?? 0;
  if (cd <= 0) return false;
  const last = sit.lastCastAtMs[pattern.id];
  return last !== undefined && sit.timeMs - last < cd;
}

export interface ScoreOptions {
  /** Ignore the per-pattern cooldown gate (fallback when everything is gated). */
  ignoreCooldown?: boolean;
  /** Which brain profile is scoring (basic: no intents; full: intents included). */
  profile?: AiProfile;
  /** Pre-computed intents (full profile); evaluated from `sit` when omitted. */
  intents?: readonly AiIntent[];
}

/**
 * Score a single pattern for the situation. Higher = more attractive.
 * A cooldown-gated pattern scores 0 — unless `ignoreCooldown`.
 */
export function scorePattern(pattern: BossPatternDef, sit: AiSituation, opts: ScoreOptions = {}): number {
  const ai = pattern.ai ?? {};
  if (!opts.ignoreCooldown && onCooldown(pattern, sit)) return 0;

  const weight = ai.weight ?? 1;
  let score = weight * rangeScore(ai.range, sit.playerDist);
  const intents = opts.intents ?? evaluateIntents(sit);
  const intentScore = (ids: readonly AiIntentId[]): number => {
    let best = 0;
    for (const intent of intents) {
      if (ids.includes(intent.id)) best = Math.max(best, intent.score);
    }
    return best;
  };
  const intentTotal = (ids: readonly AiIntentId[]): number => {
    let total = 0;
    for (const intent of intents) {
      if (ids.includes(intent.id)) total += intent.score;
    }
    return total;
  };
  // Authored pattern tags make a response explicit. This layer is opt-in for the
  // new enemyKit/hybrid fights so the canonical field AI keeps its established
  // distance profile and replay behavior.
  if (sit.situationalAI === true) {
    const tactical = [
      ...(ai.situationalIntents ?? []),
      ...(ai.attackType === 'melee' ? ['interrupt', 'punish'] as AiIntentId[] : []),
      ...(ai.attackType === 'projectile' ? ['reposition', 'punish'] as AiIntentId[] : []),
      ...(ai.attackType === 'area' ? ['burst', 'survive'] as AiIntentId[] : []),
      ...(ai.attackType === 'summon' ? ['survive', 'reposition'] as AiIntentId[] : []),
    ];
    // Each authored tactical answer contributes its own situation score. Taking
    // only the maximum hid movement/dodge responses behind a stronger generic
    // punish or interrupt intent.
    score += intentTotal(tactical) * 0.35;
    const mobility = ai.mobility ?? (ai.attackType === 'charge' ? 'dash' : 'none');
    if (mobility !== 'none') score += intentScore(['reposition', 'survive']) * 0.35;
    if ((ai.attackType === 'area' || ai.attackType === 'summon') && sit.playerCasting) score += 0.25;
    if (sit.playerDisabled) score += intentScore(['interrupt', 'punish', 'burst', 'survive']) * 0.35;
    if (sit.playerHpFraction !== undefined && sit.playerHpFraction <= 0.35 && ai.attackType !== 'summon') {
      score += intentScore(['burst', 'punish']) * 0.5;
    }
  }

  // Far/close tactical bonuses (pull a runner in, favour melee up close).
  const farAt = ai.farAt ?? ai.range?.max ?? 10;
  if (ai.farBonus !== undefined && sit.playerDist > farAt) score += ai.farBonus;
  const closeAt = ai.closeAt ?? ai.range?.min ?? 4;
  if (ai.closeBonus !== undefined && sit.playerDist < closeAt) score += ai.closeBonus;

  // Adds management: never stack summons when the arena is already busy.
  const addsAt = ai.addsAt ?? 1;
  if (ai.addsPenalty !== undefined && sit.adds >= addsAt) score += ai.addsPenalty;

  // INTENTS (full profile): how well does this pattern serve what the fight needs?
  if ((opts.profile ?? 'full') === 'full' && ai.intents !== undefined) {
    const intents = opts.intents ?? evaluateIntents(sit);
    for (const it of intents) {
      const aff = ai.intents[it.id];
      if (aff !== undefined) score += it.score * aff;
    }
  }

  // Anti-spam: a pattern used in the recent window loses a chunk of its score.
  if (sit.recentPatternIds.includes(pattern.id)) score *= 0.35;
  // No immediate repeats unless the pattern opts out.
  if (sit.lastPatternId === pattern.id && ai.allowRepeat !== true) score *= 0.05;
  // Novelty: patterns that have not been cast for a while become attractive again.
  if (score > 0) {
    const skipped = Math.min(sit.castsSince[pattern.id] ?? 0, AI_NOVELTY_CAP);
    score *= 1 + AI_NOVELTY_PER_PICK * skipped;
  }

  // Forced displacement feasibility: never throw a hook at a wall or beyond its reach.
  if (score > 0 && pattern.pull !== undefined) {
    const inRange = sit.playerDist <= pattern.pull.maxRange + 1e-9;
    const needsLos = pattern.pull.requireLineOfSight !== false;
    // A target already inside stopDistance cannot be dragged any closer (applyPull
    // would no-op), so a point-blank hook is never worth casting.
    const canCatch = inRange && sit.playerDist > pattern.pull.stopDistance + 1e-9 && !(needsLos && sit.losBlocked);
    if (!canCatch) score *= 0.05;
  }

  // Deterministic PER-PATTERN jitter (hash + situation roll): the fight stays
  // replay-safe but never becomes a fixed rotation.
  if (score > 0) {
    const j = (patternHash(pattern.id) + sit.jitter) % 1;
    score *= 0.85 + 0.3 * j;
  }
  return score;
}

// ---------------------------------------------------------------------------
// Chains — planned follow-ups of the previous cast
// ---------------------------------------------------------------------------

/**
 * The armed chain plan, if its condition holds right now:
 *  - decision-scoped plans (no ttlMs) are valid only while nothing else was cast;
 *  - `onlyIfPulled` → the LAST cast actually caught its target(s);
 *  - `onlyIfFrozen` → the player cannot move now or was disabled since the last cast;
 *  - a plan past its TTL is stale.
 * `lookup` is accepted for symmetry/future conditions that need the previous pattern.
 */
export function resolveFollowUp(
  sit: AiSituation,
  _lookup?: (id: string) => BossPatternDef | undefined,
): PendingFollowUp | null {
  const p = sit.pendingFollowUp;
  if (!p) return null;
  if (p.expiresAtMs !== null && sit.timeMs > p.expiresAtMs) return null;
  if (p.expiresAtMs === null && sit.castsTotal !== p.armedAtCast) return null; // decision-scoped
  if (p.onlyIfPulled && !(sit.pulledLastCast && sit.lastPatternId === p.fromPatternId)) return null;
  if (p.onlyIfFrozen && !sit.playerDisabled && !sit.frozenSinceLastCast && !p.sawFrozen) return null;
  if (!p.onlyIfPulled && !p.onlyIfFrozen && p.expiresAtMs !== null) return p; // unconditional TTL plan
  return p;
}

// ---------------------------------------------------------------------------
// Decision
// ---------------------------------------------------------------------------

export interface AiDecision {
  pattern: BossPatternDef;
  /** The score that selected it (for tests/debug readouts). */
  score: number;
  /** All scored candidates, best first (0 = gated by cooldown). */
  ranked: Array<{ id: string; score: number }>;
  /** The dominant intent behind this pick (full profile; absent for basic/chain). */
  intent?: string;
  /** True when the pick is a planned chain step (follow-up of the previous cast). */
  viaChain?: boolean;
}

export interface ChooseOptions {
  profile?: AiProfile;
  /** Resolves the previous pattern for chain follow-ups (required for `full`). */
  lookup?: (id: string) => BossPatternDef | undefined;
}

/**
 * Choose the next pattern from the phase-legal candidates for this situation.
 * Pure and deterministic: the same situation always yields the same pattern.
 * If every candidate is on cooldown the gate is ignored (the actor must act).
 */
export function choosePattern(
  candidates: readonly BossPatternDef[],
  sit: AiSituation,
  opts: ChooseOptions = {},
): AiDecision | null {
  if (candidates.length === 0) return null;
  const profile = opts.profile ?? 'full';
  if (candidates.length === 1) {
    return { pattern: candidates[0], score: 1, ranked: [{ id: candidates[0].id, score: 1 }] };
  }

  // 1) Chain step: an armed plan whose condition holds plays its answer (full only).
  if (profile === 'full') {
    const fu = resolveFollowUp(sit, opts.lookup);
    if (fu) {
      const planned = candidates.find((c) => c.id === fu.patternId);
      if (planned && !onCooldown(planned, sit)) {
        const s = scorePattern(planned, sit, { profile, ignoreCooldown: true });
        return {
          pattern: planned,
          score: s,
          ranked: [{ id: planned.id, score: s }],
          viaChain: true,
        };
      }
    }
  }

  // 2) Regular scoring.
  const intents = profile === 'full' ? evaluateIntents(sit) : [];
  let scored = candidates.map((c) => ({
    pattern: c,
    score: scorePattern(c, sit, { profile, intents }),
  }));
  if (!scored.some((s) => s.score > 0)) {
    // Everything is gated: ignore cooldowns, the actor still has to do something.
    scored = candidates.map((c) => ({
      pattern: c,
      score: scorePattern(c, sit, { profile, intents, ignoreCooldown: true }) || 1e-6,
    }));
  }
  scored.sort((a, b) => b.score - a.score || a.pattern.id.localeCompare(b.pattern.id));
  const best = scored[0];

  // Dominant intent for the picked pattern (debug/tests).
  let intent: string | undefined;
  if (profile === 'full' && intents.length > 0) {
    const aff = best.pattern.ai?.intents;
    let bestContribution = 0;
    for (const it of intents) {
      const a = aff?.[it.id];
      if (a === undefined) continue;
      const contrib = it.score * a;
      if (contrib > bestContribution) {
        bestContribution = contrib;
        intent = it.id;
      }
    }
  }

  const decision: AiDecision = {
    pattern: best.pattern,
    score: best.score,
    ranked: scored.map((s) => ({ id: s.pattern.id, score: s.score })),
  };
  if (intent !== undefined) decision.intent = intent;
  return decision;
}

/** Phase-eligible candidates for a decision. */
export function candidatesForPhase(
  defs: { bossPatterns: { all(): BossPatternDef[] } },
  phase: PhaseId,
): BossPatternDef[] {
  return defs.bossPatterns.all().filter((p) => p.phases.includes(phase));
}
