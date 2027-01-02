// engine/core/combat.ts
// Step 3 — pure combat pipeline: preview(event, world) → result (NO mutation),
// apply(result, world) (mutation ONLY through the result), resolveEvent = preview+apply.
// Every damage source (direct hit, DoT tick, counterattack) shares one path and every
// damage result carries attribution for a future DPS adapter.
//
// Pure damage: bonus-vs-immune behavior, no map clearing. Ordinary immunity stays
// effective: a non-pure immune matchup is fully blocked; a pure hit against an immune
// matchup gets the bonus multiplier instead of being blocked.

import type { CombatEvent, DamageEvent, DotTickEvent, CounterattackEvent, HealEvent, ExecuteEvent } from './events.js';
import type {
  CombatResult,
  DamageResult,
  ExecuteResult,
  StatusResult,
  SpawnResult,
  BossAttackResult,
  NoopResult,
  Attribution,
} from './results.js';

// Note: ExecuteResult / BossAttackResult / NoopResult are used via structural literals in
// this module; imports kept for type-level documentation of the union members.
import type { CombatPipeline, CombatPipelineDeps } from './combat-contracts.js';
import type { World } from '../sim/world.js';
import type { Actor } from '../sim/actor.js';
import { isAlive } from '../sim/actor.js';
import { allocateSpawnId, getActor, removeActor } from '../sim/world.js';
import { INACTIVE_PROPOSAL } from './config.js';
import { damageDealtMultiplier, damageTakenMultiplier } from './status.js';
import { nextPhase, phaseIndex } from './types.js';
import { isDodgeInvulnerable } from '../sim/dodge.js';
import {
  collectHeroPassiveProcEvents,
  heroPassiveDamageDealtMultiplier,
  heroPassiveDamageTakenMultiplier,
  heroHealingSpent,
  setHeroHealingSpent,
} from '../sim/hero-passives.js';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function findActor(world: World, id: string): Actor | undefined {
  return world.actors.get(id);
}

/** Pure damage bonus against immune matchups. Guard future-proofs a zero/absent value. */
function pureBonusVsImmune(): number {
  const b = INACTIVE_PROPOSAL.pureDamage.bonusVsImmune;
  return Number.isFinite(b) && b > 0 ? b : 2;
}

/**
 * Core damage calculation shared by the damage, dotTick, and counterattack paths.
 * PURE: reads world/actors, never mutates.
 */
function previewDamage(
  world: World,
  p: {
    sourceId: string;
    targetId: string;
    damageType: DamageEvent['damageType'];
    element?: DamageEvent['element'];
    amount: number;
    abilityId?: string;
    projectileId?: string;
    projectileDistance?: number;
    baseType?: DamageEvent['baseType'];
    tick?: number;
    source: DamageResult['source'];
    isExecution?: boolean;
  },
  deps: CombatPipelineDeps,
): CombatResult {
  const target = findActor(world, p.targetId);
  if (!target) return { kind: 'noop', reason: `no target '${p.targetId}'` };
  if (!isAlive(target)) return { kind: 'noop', reason: 'target is dead' };

  let requested = Math.max(0, p.amount);
  let blocked = 0;

  // Status damage modifiers: outgoing from the source, incoming on the target.
  // Pure damage is never reduced by modifiers (it is exempt from mitigation effects).
  if (p.damageType !== 'pure') {
    const src = world.actors.get(p.sourceId);
    const dealtMult = src ? damageDealtMultiplier(src) : 1;
    const takenMult = damageTakenMultiplier(target);
    if (dealtMult !== 1 || takenMult !== 1) {
      requested = requested * dealtMult * takenMult;
    }
    // Persistent hero passives are pure multipliers, folded before arena and
    // mitigation just like other outgoing/incoming modifiers.
    if (src) requested *= heroPassiveDamageDealtMultiplier(src, deps.definitions, {
      ...(p.projectileId !== undefined ? { projectileId: p.projectileId } : {}),
      ...(p.projectileDistance !== undefined ? { projectileDistance: p.projectileDistance } : {}),
    });
    requested *= heroPassiveDamageTakenMultiplier(target, deps.definitions);
    // Arena/element multiplier dep (pure; e.g. elemental surge). Guarded to a
    // sane positive finite value so a bad dep cannot zero/NaN the hit.
    if (deps.damageMultiplier) {
      const m = deps.damageMultiplier({
        requested,
        sourceId: p.sourceId,
        target,
        damageType: p.damageType,
        element: p.element,
        abilityId: p.abilityId,
      });
      if (Number.isFinite(m) && m > 0) requested = requested * m;
    }
  }
  let after = requested;

  if (target.invulnerable === true || isDodgeInvulnerable(target, world.timeMs)) {
    // Runtime invulnerability (e.g. the caster during an enrage cast or an active
    // dodge): EVERYTHING is blocked — pure damage included. Not a def: only the engine flips it.
    blocked = requested;
    after = 0;
  } else if (p.damageType === 'pure') {
    // Pure damage is never blocked by immunity and never mitigated. If the underlying
    // (baseType) matchup is immune, it gains the bonus instead — bonus-vs-immune,
    // not map clearing: the hit still applies only to its single target.
    const base = p.baseType ?? 'pure';
    const immuneMatchup = base !== 'pure' && target.immuneTo.includes(base);
    after = immuneMatchup ? requested * pureBonusVsImmune() : requested;
  } else if (target.immuneTo.includes(p.damageType)) {
    // Ordinary immunity remains effective.
    blocked = requested;
    after = 0;
  } else if (deps.mitigation) {
    after = Math.max(0, deps.mitigation(requested, target));
    blocked = requested - after;
  }

  const dealt = Math.min(after, Math.max(0, target.hp));
  const lethal = dealt >= target.hp && target.hp > 0;

  const attribution: Attribution = {
    sourceId: p.sourceId,
    damageType: p.damageType,
    element: p.element,
    isExecution: p.isExecution ?? false,
  };
  if (p.abilityId !== undefined) attribution.abilityId = p.abilityId;
  if (p.tick !== undefined) attribution.tick = p.tick;

  return {
    kind: 'damage',
    source: p.source,
    targetId: p.targetId,
    requested,
    blocked,
    dealt,
    lethal,
    attribution,
  };
}

function isPhaseLessElite(source: Actor): boolean {
  return source.kind === 'elite' && source.phase === undefined;
}

/** Validate an explicit boss/elite-AoE execution context. PURE. */
function checkExecutionContext(
  world: World,
  e: ExecuteEvent,
  deps: CombatPipelineDeps,
): { ok: true } | { ok: false; reason: string } {
  if (!e.inDangerZone) return { ok: false, reason: 'target is outside the danger zone (escaped)' };

  const source = findActor(world, e.sourceId);
  if (!source) return { ok: false, reason: `no source '${e.sourceId}'` };
  if (!isAlive(source)) return { ok: false, reason: 'source is not alive' };
  if (source.kind !== 'boss' && source.kind !== 'elite') {
    return { ok: false, reason: 'execution source must be a boss/elite (boss-AoE rule)' };
  }
  const phaseLessElite = isPhaseLessElite(source);
  if (!phaseLessElite) {
    if (source.phase === undefined) {
      return { ok: false, reason: source.kind === 'boss' ? 'boss has no explicit phase' : 'elite has no explicit phase' };
    }
    if (source.phase !== e.phase) {
      return { ok: false, reason: `wrong phase: event phase '${e.phase}' but boss is '${source.phase}'` };
    }
  }

  const pattern = deps.definitions.bossPatterns.tryGet(e.patternId);
  if (!pattern) return { ok: false, reason: `unknown pattern '${e.patternId}'` };
  if (!pattern.execution) return { ok: false, reason: `pattern '${e.patternId}' is not an execution pattern` };
  if (!phaseLessElite && !pattern.phases.includes(e.phase)) {
    return { ok: false, reason: `pattern '${e.patternId}' is not available in phase '${e.phase}'` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// preview(event, world) — PURE
// ---------------------------------------------------------------------------

export function preview(event: CombatEvent, world: World, deps: CombatPipelineDeps): CombatResult {
  switch (event.kind) {
    case 'damage':
      return previewDamage(
        world,
        {
          sourceId: event.sourceId,
          targetId: event.targetId,
          damageType: event.damageType,
          element: event.element,
          amount: event.amount,
          abilityId: event.abilityId,
          projectileId: event.projectileId,
          projectileDistance: event.projectileDistance,
          baseType: event.baseType,
          source: 'damage',
        },
        deps,
      );

    case 'dotTick': {
      const e = event as DotTickEvent;
      return previewDamage(
        world,
        {
          sourceId: e.sourceId,
          targetId: e.targetId,
          damageType: e.damageType,
          amount: e.amount,
          abilityId: e.abilityId,
          tick: e.tick,
          source: 'dotTick',
        },
        deps,
      );
    }

    case 'counterattack': {
      const e = event as CounterattackEvent;
      return previewDamage(
        world,
        {
          sourceId: e.sourceId,
          targetId: e.targetId,
          damageType: e.damageType,
          amount: e.amount,
          source: 'counterattack',
        },
        deps,
      );
    }

    case 'execute': {
      const e = event;
      const attribution: Attribution = {
        sourceId: e.sourceId,
        damageType: 'pure',
        isExecution: true,
      };
      if (e.abilityId !== undefined) attribution.abilityId = e.abilityId;

      const chk = checkExecutionContext(world, e, deps);
      if (!chk.ok) {
        return {
          kind: 'execute',
          sourceId: e.sourceId,
          targetId: e.targetId,
          patternId: e.patternId,
          phase: e.phase,
          executed: false,
          reason: chk.reason,
          attribution,
        };
      }

      const target = findActor(world, e.targetId);
      if (target && (target.invulnerable === true || isDodgeInvulnerable(target, world.timeMs))) {
        return {
          kind: 'execute',
          sourceId: e.sourceId,
          targetId: e.targetId,
          patternId: e.patternId,
          phase: e.phase,
          executed: false,
          reason: 'target is invulnerable',
          attribution,
        };
      }
      if (!target) {
        return {
          kind: 'execute',
          sourceId: e.sourceId,
          targetId: e.targetId,
          patternId: e.patternId,
          phase: e.phase,
          executed: false,
          reason: `no target '${e.targetId}'`,
          attribution,
        };
      }
      if (!isAlive(target)) {
        return {
          kind: 'execute',
          sourceId: e.sourceId,
          targetId: e.targetId,
          patternId: e.patternId,
          phase: e.phase,
          executed: false,
          reason: 'target is dead',
          attribution,
        };
      }
      return {
        kind: 'execute',
        sourceId: e.sourceId,
        targetId: e.targetId,
        patternId: e.patternId,
        phase: e.phase,
        executed: true,
        attribution,
      };
    }

    case 'heal': {
      const e = event as HealEvent;
      const target = findActor(world, e.targetId);
      if (!target) return { kind: 'noop', reason: `no target '${e.targetId}'` };
      if (!isAlive(target)) return { kind: 'noop', reason: 'target is dead' };
      const capKey = e.healingCapKey ?? e.abilityId ?? e.sourceId;
      const source = findActor(world, e.sourceId);
      const spent = e.healingCap !== undefined && capKey !== undefined
        ? heroHealingSpent(source, capKey)
        : 0;
      const capRemaining = e.healingCap === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, e.healingCap - spent);
      const requested = Math.min(Math.max(0, e.amount), capRemaining);
      const healed = Math.min(requested, Math.max(0, target.maxHp - target.hp));
      return {
        kind: 'heal',
        sourceId: e.sourceId,
        targetId: e.targetId,
        requested,
        healed,
        ...(e.abilityId !== undefined ? { abilityId: e.abilityId } : {}),
        ...(e.healingCap !== undefined && capKey !== undefined
          ? { healingCapKey: capKey, healingCapSpent: spent + healed }
          : {}),
      };
    }

    case 'statusApply': {
      const target = findActor(world, event.targetId);
      const attribution = { sourceId: event.sourceId, abilityId: event.abilityId };
      if (!target) {
        return { kind: 'statusApply', targetId: event.targetId, statusId: event.statusId, applied: false, reason: `no target '${event.targetId}'`, sourceId: event.sourceId, abilityId: event.abilityId, attribution };
      }
      if (!isAlive(target)) {
        return { kind: 'statusApply', targetId: event.targetId, statusId: event.statusId, applied: false, reason: 'target is dead', sourceId: event.sourceId, abilityId: event.abilityId, attribution };
      }
      const def = deps.definitions.statuses.tryGet(event.statusId);
      if (!def) {
        return { kind: 'statusApply', targetId: event.targetId, statusId: event.statusId, applied: false, reason: `unknown status '${event.statusId}'`, sourceId: event.sourceId, abilityId: event.abilityId, attribution };
      }
      const stacks = event.stacks ?? 1;
      // Bosses resist authored control only, not every harmful status (burns,
      // curses and other explicit DoTs remain legal). Keep this at the status
      // definition rather than an actor-wide immunity flag.
      if (def.bossImmune && target.kind === 'boss') {
        return { kind: 'statusApply', targetId: event.targetId, statusId: event.statusId, applied: false, reason: 'boss is immune to this control', sourceId: event.sourceId, abilityId: event.abilityId, attribution };
      }
      if (!Number.isInteger(stacks) || stacks < 1) {
        return { kind: 'statusApply', targetId: event.targetId, statusId: event.statusId, applied: false, reason: 'stacks must be a positive integer', sourceId: event.sourceId, abilityId: event.abilityId, attribution };
      }
      // Faction-bound statuses are deliberately not zone/debug pseudo-source
      // effects. A source must be an actor present in the world; summoned actors
      // are actors too and therefore use the same explicit event path.
      if (def.factionTarget) {
        const source = findActor(world, event.sourceId);
        if (!source) {
          return { kind: 'statusApply', targetId: event.targetId, statusId: event.statusId, applied: false, reason: `status '${event.statusId}' requires an actor or summon source`, sourceId: event.sourceId, abilityId: event.abilityId, attribution };
        }
        const factionMatches = def.factionTarget === 'opposing'
          ? target.team !== source.team
          : target.team === source.team;
        if (!factionMatches) {
          return { kind: 'statusApply', targetId: event.targetId, statusId: event.statusId, applied: false, reason: `status '${event.statusId}' has an invalid faction target`, sourceId: event.sourceId, abilityId: event.abilityId, attribution };
        }
      }
      // Expired records are retained for serialization/history, but they are not
      // active stack containers. Reapplication must start a fresh buildup.
      const existing = target.components.statuses?.find((s) => s.statusId === event.statusId && s.remainingMs > 0);
      // Only an explicitly defined cap on the content DEF is honored here. There is
      // no implicit global cap and no inactive proposal value applied as live balance.
      if (def.maxStacks !== undefined && existing && def.stacking !== 'refresh') {
        if (existing.stacks + stacks > def.maxStacks) {
          return { kind: 'statusApply', targetId: event.targetId, statusId: event.statusId, applied: false, reason: 'stack cap reached', sourceId: event.sourceId, abilityId: event.abilityId, attribution };
        }
      }
      const res: StatusResult = {
        kind: 'statusApply',
        targetId: event.targetId,
        statusId: event.statusId,
        applied: true,
        durationMs: event.duration ?? def.durationMs,
        stacks,
        sourceId: event.sourceId,
        abilityId: event.abilityId,
        attribution,
      };
      if (def.tick) {
        res.tickEveryMs = def.tick.everyMs;
        res.tickAmount = def.tick.amount;
        res.tickDamageType = def.tick.damageType;
      }
      if (def.modifiers) res.modifiers = { ...def.modifiers };
      if (def.perStack) res.perStack = true;
      if (def.stacking) res.stacking = def.stacking;
      if (def.stunAtStacks !== undefined) res.stunAtStacks = def.stunAtStacks;
      if (def.taunt !== undefined) res.taunt = def.taunt;
      // Freeze-into-stun: this application would reach the threshold → consume later
      // in apply() and apply the freeze status through the same result path.
      if (def.stunAtStacks !== undefined && def.freezeStatusId) {
        const nextStacks = def.stacking === 'refresh'
          ? 1
          : (existing ? existing.stacks : 0) + stacks;
        if (nextStacks >= def.stunAtStacks) {
          const fz = deps.definitions.statuses.tryGet(def.freezeStatusId);
          if (fz) {
            res.freeze = { statusId: fz.id, durationMs: fz.durationMs };
            if (fz.modifiers) res.freeze.modifiers = { ...fz.modifiers };
          }
        }
      }
      return res;
    }

    case 'statusRemove': {
      const target = findActor(world, event.targetId);
      if (!target) {
        return { kind: 'statusRemove', targetId: event.targetId, statusId: event.statusId, removed: false, reason: `no target '${event.targetId}'` };
      }
      const has = target.components.statuses?.some((s) => s.statusId === event.statusId && s.remainingMs > 0);
      if (!has) {
        return { kind: 'statusRemove', targetId: event.targetId, statusId: event.statusId, removed: false, reason: 'status not active' };
      }
      return { kind: 'statusRemove', targetId: event.targetId, statusId: event.statusId, removed: true };
    }

    case 'summonRemove': {
      // The registry is the lifecycle authority, even if an old/broken snapshot
      // already lost the corresponding actor. apply() cleans both representations.
      if (!world.summons?.byId.has(event.targetId)) {
        return { kind: 'noop', reason: `summon '${event.targetId}' is not registered` };
      }
      return { kind: 'summonRemove', targetId: event.targetId, removed: true, reason: event.reason };
    }

    case 'minionSpawn':
    case 'deployablePlace':
    case 'hazardArm': {
      const actorKind =
        event.kind === 'minionSpawn' ? 'minion' : event.kind === 'deployablePlace' ? 'deployable' : 'hazard';
      const defId =
        event.kind === 'minionSpawn'
          ? event.minionDefId
          : event.kind === 'deployablePlace'
            ? event.deployableDefId
            : event.hazardDefId;
      const def = deps.definitions.actors.tryGet(defId);
      if (!def) return { kind: 'noop', reason: `unknown ${actorKind} definition '${defId}'` };
      if ((event.pos.x !== 0 || event.pos.y !== 0) && (!Number.isFinite(event.pos.x) || !Number.isFinite(event.pos.y))) {
        return { kind: 'noop', reason: 'invalid spawn position' };
      }
      // Pre-allocate the deterministic spawn id at preview time so the result fully
      // describes the mutation; apply() does not re-derive anything.
      const spawnIndex = world.nextSpawnIndex;
      const spawnedId = `${defId}_${spawnIndex}`;
      const res: SpawnResult = {
        kind: 'spawn',
        spawnedId,
        actorKind,
        defId,
        ownerId: event.sourceId,
        pos: { x: event.pos.x, y: event.pos.y },
        spawnIndex,
      };
      if ((def.kind === 'boss' || def.kind === 'elite') && def.phase !== undefined) res.phase = def.phase;
      return res;
    }

    case 'bossAttack': {
      const pattern = deps.definitions.bossPatterns.tryGet(event.patternId);
      const base = {
        kind: 'bossAttack' as const,
        sourceId: event.sourceId,
        patternId: event.patternId,
        phase: event.phase,
      };
      const source = findActor(world, event.sourceId);
      if (!source) return { ...base, accepted: false, reason: `no source '${event.sourceId}'` };
      if (!isAlive(source)) return { ...base, accepted: false, reason: 'source is not alive' };
      if (!pattern) return { ...base, accepted: false, reason: `unknown pattern '${event.patternId}'` };
      const phaseLessElite = isPhaseLessElite(source);
      if (!phaseLessElite && source.phase !== event.phase) {
        return { ...base, accepted: false, reason: `phase mismatch: pattern phase '${event.phase}' but boss is '${source.phase ?? 'none'}'` };
      }
      if (!phaseLessElite && !pattern.phases.includes(event.phase)) {
        return { ...base, accepted: false, reason: `pattern '${event.patternId}' is not available in phase '${event.phase}'` };
      }
      return { ...base, accepted: true };
    }

    default: {
      // Exhaustiveness guard — an unknown event kind is a bug, surface it as a noop.
      return { kind: 'noop', reason: `unknown event kind '${String((event as { kind?: string }).kind)}'` };
    }
  }
}

// ---------------------------------------------------------------------------
// apply(result, world) — mutates ONLY through the result
// ---------------------------------------------------------------------------

export function apply(result: CombatResult, world: World): void {
  switch (result.kind) {
    case 'damage': {
      const target = findActor(world, result.targetId);
      if (!target) return;
      if (result.dealt > 0) {
        target.hp = Math.max(0, target.hp - result.dealt);
      }
      if (target.hp <= 0) {
        target.hp = 0;
        target.alive = false;
      }
      return;
    }

    case 'heal': {
      const target = findActor(world, result.targetId);
      if (!target || !isAlive(target) || result.healed <= 0) return;
      target.hp = Math.min(target.maxHp, target.hp + result.healed);
      if (result.healingCapKey !== undefined && result.healingCapSpent !== undefined) {
        const source = findActor(world, result.sourceId);
        if (source) setHeroHealingSpent(source, result.healingCapKey, result.healingCapSpent);
      }
      return;
    }

    case 'execute': {
      if (!result.executed) return;
      const target = findActor(world, result.targetId);
      if (!target) return;
      target.hp = 0;
      target.alive = false;
      return;
    }

    case 'statusApply': {
      if (!result.applied) return;
      const target = findActor(world, result.targetId);
      if (!target) return;
      if (!target.components.statuses) target.components.statuses = [];
      const statuses = target.components.statuses;
      const requestedStacks = result.stacks ?? 1;
      const existingIndex = statuses.findIndex((s) => s.statusId === result.statusId && s.remainingMs > 0);
      if (existingIndex >= 0) {
        const existing = statuses[existingIndex];
        existing.remainingMs = Math.max(existing.remainingMs, result.durationMs ?? existing.remainingMs);
        existing.stacks = result.stacking === 'refresh'
          ? 1
          : existing.stacks + requestedStacks;
        if (result.modifiers) existing.modifiers = { ...result.modifiers };
        if (result.perStack) existing.perStack = true;
        if (result.stunAtStacks !== undefined) existing.stunAtStacks = result.stunAtStacks;
        if (result.taunt !== undefined) {
          existing.taunt = result.taunt;
          if (result.taunt) existing.sourceId = result.sourceId;
        }
      } else {
        // Replace an expired record rather than adding to its old stack count. This
        // also resets DoT progress: a new application is a new status instance.
        const fresh = {
          statusId: result.statusId,
          sourceId: result.sourceId,
          remainingMs: result.durationMs ?? 0,
          stacks: result.stacking === 'refresh' ? 1 : requestedStacks,
          tickAccumMs: 0,
          tickIndex: 0,
          abilityId: result.abilityId,
          tickEveryMs: result.tickEveryMs,
          tickAmount: result.tickAmount,
          tickDamageType: result.tickDamageType,
          modifiers: result.modifiers ? { ...result.modifiers } : undefined,
          perStack: result.perStack,
          stunAtStacks: result.stunAtStacks,
          taunt: result.taunt,
        };
        const expiredIndex = statuses.findIndex((s) => s.statusId === result.statusId);
        if (expiredIndex >= 0) statuses[expiredIndex] = fresh;
        else statuses.push(fresh);
      }
      if (result.freeze) {
        const freeze = result.freeze;
        // Freeze-into-stun: the buildup is consumed and the freeze status is applied.
        const cur = statuses.find((s) => s.statusId === result.statusId);
        if (cur) {
          cur.stacks = 0;
          cur.remainingMs = 0;
        }
        const freezeIndex = statuses.findIndex((s) => s.statusId === freeze.statusId && s.remainingMs > 0);
        if (freezeIndex >= 0) {
          const fz = statuses[freezeIndex];
          fz.remainingMs = Math.max(fz.remainingMs, freeze.durationMs);
          fz.stacks = Math.max(1, fz.stacks);
          if (freeze.modifiers) fz.modifiers = { ...freeze.modifiers };
        } else {
          const freshFreeze = {
            statusId: freeze.statusId,
            sourceId: result.sourceId,
            remainingMs: freeze.durationMs,
            stacks: 1,
            tickAccumMs: 0,
            tickIndex: 0,
            modifiers: freeze.modifiers ? { ...freeze.modifiers } : undefined,
          };
          const expiredFreezeIndex = statuses.findIndex((s) => s.statusId === freeze.statusId);
          if (expiredFreezeIndex >= 0) statuses[expiredFreezeIndex] = freshFreeze;
          else statuses.push(freshFreeze);
        }
      }
      return;
    }

    case 'statusRemove': {
      if (!result.removed) return;
      const target = findActor(world, result.targetId);
      if (!target || !target.components.statuses) return;
      target.components.statuses = target.components.statuses.filter((s) => s.statusId !== result.statusId);
      return;
    }

    case 'summonRemove': {
      if (!result.removed) return;
      const target = findActor(world, result.targetId);
      if (target) target.alive = false;
      removeActor(world, result.targetId);
      world.summons?.byId.delete(result.targetId);
      return;
    }

    case 'spawn': {
      // The world's spawn index advances to the slot reserved at preview time.
      // Materializing the actual actor is wired at the content step; the deterministic
      // id + index advance is the engine-level contract here.
      world.nextSpawnIndex = Math.max(world.nextSpawnIndex, result.spawnIndex + 1);
      return;
    }

    case 'bossAttack': {
      // Full boss state machine (telegraph → danger → active → recovery) is Step 6.
      // Acceptance is already recorded in the result; nothing to mutate yet.
      return;
    }

    case 'noop':
      return;
  }
}

// ---------------------------------------------------------------------------
// resolveEvent + pipeline factory
// ---------------------------------------------------------------------------

export function resolveEvent(world: World, event: CombatEvent, deps: CombatPipelineDeps): CombatResult {
  const result = preview(event, world, deps);
  apply(result, world);
  return result;
}

export function createCombatPipeline(deps: CombatPipelineDeps): CombatPipeline {
  const pipeline: CombatPipeline = {
    preview: (event, world) => preview(event, world, deps),
    apply: (result, world) => apply(result, world),
    resolveEvent: (world, event) => {
      const result = resolveEvent(world, event, deps);
      // Passive procs are post-apply orchestration, never hidden mutations in
      // preview(). Feed them back through the public pipeline so attribution,
      // immunity, status reactions and kill observers remain consistent.
      if (event.kind === 'damage' && result.kind === 'damage' && result.dealt > 0 && deps.definitions) {
        const source = findActor(world, event.sourceId);
        const target = findActor(world, event.targetId);
        if (source && target) {
          for (const procEvent of collectHeroPassiveProcEvents(source, target, event, deps.definitions)) {
            pipeline.resolveEvent(world, procEvent);
          }
        }
      }
      if (event.kind === 'damage' && result.kind === 'damage') {
        pipeline.afterDamage?.(world, pipeline, event, result);
      } else if (event.kind === 'statusApply' && result.kind === 'statusApply') {
        pipeline.afterStatusApply?.(world, pipeline, event, result);
      }
      return result;
    },
    definitions: deps.definitions,
  };
  return pipeline;
}

// ---------------------------------------------------------------------------
// Deterministic DoT tick emitter — ticks flow through the SAME dotTick event path.
// ---------------------------------------------------------------------------

/**
 * Advances status timers for `target` by `dtMs` and returns dotTick events due this
 * step. Does NOT mutate the world; the caller applies the events via the pipeline,
 * then calls commitStatusTimers to persist the timer progress.
 */
export function collectDotTicks(target: Actor, dtMs: number): DotTickEvent[] {
  const events: DotTickEvent[] = [];
  const statuses = target.components.statuses ?? [];
  for (const s of statuses) {
    if (s.remainingMs <= 0) continue;
    const every = s.tickEveryMs;
    if (!every || every <= 0 || !s.tickAmount) continue;
    let accum = s.tickAccumMs + dtMs;
    let idx = s.tickIndex;
    while (accum >= every) {
      accum -= every;
      idx += 1;
      events.push({
        kind: 'dotTick',
        sourceId: s.sourceId,
        targetId: target.id,
        statusId: s.statusId,
        damageType: s.tickDamageType ?? 'magical',
        // DoT scales with stacks (1 classic stack-model); stacks never multiply modifiers.
        amount: s.tickAmount * Math.max(1, s.stacks),
        tick: idx,
        abilityId: s.abilityId,
      });
    }
  }
  return events;
}

/** Persists timer progress computed by collectDotTicks. Mutation is timer-only. */
export function commitStatusTimers(target: Actor, dtMs: number): void {
  const statuses = target.components.statuses ?? [];
  for (const s of statuses) {
    if (s.remainingMs <= 0) continue;
    const every = s.tickEveryMs;
    if (every && every > 0 && s.tickAmount) {
      let accum = s.tickAccumMs + dtMs;
      while (accum >= every) {
        accum -= every;
        s.tickIndex += 1;
      }
      s.tickAccumMs = accum;
    }
    s.remainingMs = Math.max(0, s.remainingMs - dtMs);
  }
}

export { nextPhase, phaseIndex };
