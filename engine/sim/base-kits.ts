// Automatic base-class 1+2+1 runtime. The scheduler owns planned casts; combat
// pipeline hooks own post-hit, incoming-damage, projectile and miss reactions.
// No function in this module creates a player input or a new UI control.

import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import type { ProjectileInstance } from '../core/projectile.js';
import { damageEvent, statusApplyEvent } from '../core/events.js';
import { dist } from '../core/math.js';
import { HERO_BASE_KIT_BALANCE } from '../core/base-kit-balance.js';
import {
  heroAbilityBindingForActor,
  heroBaseKitForClass,
  type HeroAbilityDefinition,
  type HeroBaseKitDefinition,
} from '../core/hero_abilities.js';
import { isAlive, type Actor } from './actor.js';
import type { World } from './world.js';
import {
  abilityCooldownRemaining,
  automaticAbilityTarget,
  setAbilityCooldown,
} from './abilities.js';
import { isDodgeInvulnerable } from './dodge.js';
import { applyKnockback } from './pulls.js';
import { isStunned } from '../core/status.js';
import {
  applyCastFear,
  applyCastInterrupt,
  applyCastPause,
  enemyIsCasting,
} from './cast-control.js';
import {
  baseKitState,
  basicAbilityForClass,
  clearBasicCooldownRefund,
  hasBaseKitStatus,
  isBaseKitLoadout,
  noteBasicCooldownRefund,
  resolveBaseKitBasicAbility,
} from './base-kit-rules.js';
import { recordHeroAbilityFeedback } from './hero_abilities.js';
import type { HeroAbilityPlanEntry } from './hero-scheduler.js';
import type { AbilityActionInput } from './input.js';

const EVENT_DRIVEN = new Set(['mag_base_barrier', 'mag_base_reserve']);
const installedPipelines = new WeakSet<CombatPipeline>();

function kitFor(actor: Actor, defs: DefinitionSet): HeroBaseKitDefinition | undefined {
  if (!isBaseKitLoadout(actor)) return undefined;
  return heroBaseKitForClass(defs, actor.components.heroAbilities?.heroClass);
}

function opposing(actor: Actor, candidate: Actor): boolean {
  return candidate.id !== actor.id && candidate.team !== 'neutral' && candidate.team !== actor.team;
}

function inPool(targetPool: readonly string[] | undefined, actor: Actor): boolean {
  return targetPool === undefined || targetPool.includes(actor.id);
}

function enemiesInRange(
  world: World,
  actor: Actor,
  radius: number,
  targetPool?: readonly string[],
): Actor[] {
  return [...world.actors.values()]
    .filter((candidate) => isAlive(candidate) && opposing(actor, candidate)
      && inPool(targetPool, candidate) && dist(actor.pos, candidate.pos) <= radius + candidate.radius)
    .sort((a, b) => dist(actor.pos, a.pos) - dist(actor.pos, b.pos) || a.id.localeCompare(b.id));
}

function registeredDef(defs: DefinitionSet, actor: Actor, abilityId: string): AbilityDef | undefined {
  const binding = heroAbilityBindingForActor(defs, actor, abilityId);
  // Base-kit abilities are player-only. Only the four basic attacks may use the
  // shared registry; a same-id enemy adaptation must never become a fallback.
  if (binding && binding.slot !== 'basic') return defs.heroCombatAbilities.tryGet(abilityId);
  return defs.heroCombatAbilities.tryGet(abilityId) ?? defs.abilities.tryGet(abilityId);
}

function unlocked(actor: Actor, abilityId: string): boolean {
  const progression = actor.components.heroProgression;
  return !progression || (progression.abilityLevels[abilityId] ?? 0) > 0;
}

function recordEventActivation(
  defs: DefinitionSet,
  actor: Actor,
  abilityId: string,
  nowMs: number,
): void {
  const component = actor.components.heroAbilities;
  if (!component) return;
  const binding = heroAbilityBindingForActor(defs, actor, abilityId);
  recordHeroAbilityFeedback(component, {
    actorId: actor.id, abilityId, accepted: true, results: [],
  }, binding, nowMs);
}

function activateEventBuff(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  actor: Actor,
  abilityId: string,
  statusId: string,
): boolean {
  if (!kitFor(actor, defs) || !unlocked(actor, abilityId)) return false;
  const now = world.timeMs;
  if (abilityCooldownRemaining(actor, abilityId, now) > 0) return false;
  const def = registeredDef(defs, actor, abilityId);
  if (!def) return false;
  setAbilityCooldown(actor, abilityId, now + (def.cooldownMs ?? 0));
  pipeline.resolveEvent(world, statusApplyEvent({
    sourceId: actor.id, targetId: actor.id, statusId, abilityId,
  }));
  recordEventActivation(defs, actor, abilityId, now);
  return true;
}

function basicDef(defs: DefinitionSet, actor: Actor): AbilityDef | undefined {
  const id = basicAbilityForClass(actor);
  return id ? registeredDef(defs, actor, id) : undefined;
}

function targetedInput(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  def: AbilityDef,
  target: Actor,
  targetPool?: readonly string[],
): AbilityActionInput | undefined {
  const selected = automaticAbilityTarget(world, actor, def, undefined, targetPool, target.id);
  if (!selected?.target) return undefined;
  return {
    abilityId: def.id,
    targetId: target.id,
    ...(targetPool !== undefined ? { targetPool: [...targetPool] } : {}),
  };
}

function selfInput(abilityId: string, targetPool?: readonly string[]): AbilityActionInput {
  return { abilityId, ...(targetPool !== undefined ? { targetPool: [...targetPool] } : {}) };
}

function behindTarget(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  targetPool?: readonly string[],
): Actor | undefined {
  const def = registeredDef(defs, actor, 'war_base_turn');
  if (!def) return undefined;
  const facingLength = Math.hypot(actor.facing.x, actor.facing.y);
  if (facingLength <= 1e-9) return undefined;
  const fx = actor.facing.x / facingLength;
  const fy = actor.facing.y / facingLength;
  const candidates = enemiesInRange(world, actor, def.range ?? 2.4, targetPool)
    .filter((candidate) => {
      const dx = candidate.pos.x - actor.pos.x;
      const dy = candidate.pos.y - actor.pos.y;
      const length = Math.hypot(dx, dy);
      return length > 1e-9 && (dx / length) * fx + (dy / length) * fy < -0.2;
    });
  return candidates.find((candidate) => targetedInput(world, defs, actor, def, candidate, targetPool) !== undefined);
}

function castingTarget(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  abilityId: string,
  targetPool?: readonly string[],
): Actor | undefined {
  const def = registeredDef(defs, actor, abilityId);
  if (!def) return undefined;
  return enemiesInRange(world, actor, def.range ?? 2.2, targetPool)
    .find((candidate) => enemyIsCasting(candidate)
      && targetedInput(world, defs, actor, def, candidate, targetPool) !== undefined);
}

function reachTarget(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  targetPool?: readonly string[],
): Actor | undefined {
  const basic = basicDef(defs, actor);
  if (!basic || basic.range === undefined) return undefined;
  const extendedRange = basic.range + HERO_BASE_KIT_BALANCE.warrior.reachRangeBonus;
  const visibleDef = { ...basic, range: extendedRange, requireLineOfSight: true };
  const nearestVisible = enemiesInRange(world, actor, extendedRange, targetPool)
    .find((candidate) => automaticAbilityTarget(
      world, actor, visibleDef, undefined, targetPool, candidate.id,
    ) !== undefined);
  if (!nearestVisible) return undefined;
  const distance = dist(actor.pos, nearestVisible.pos);
  return distance > basic.range + nearestVisible.radius ? nearestVisible : undefined;
}

function pendingTarget(
  world: World,
  actor: Actor,
  id: string | undefined,
  untilMs: number | undefined,
  range: number,
  targetPool?: readonly string[],
): Actor | undefined {
  if (!id || (untilMs ?? 0) <= world.timeMs) return undefined;
  const target = world.actors.get(id);
  if (!target || !isAlive(target) || !opposing(actor, target) || !inPool(targetPool, target)) return undefined;
  return dist(actor.pos, target.pos) <= range + target.radius ? target : undefined;
}

function triggerInput(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  abilityId: string,
  targetPool?: readonly string[],
): AbilityActionInput | undefined {
  const def = registeredDef(defs, actor, abilityId);
  if (!def) return undefined;
  switch (abilityId) {
    case 'war_base_turn': {
      const target = behindTarget(world, defs, actor, targetPool);
      return target ? targetedInput(world, defs, actor, def, target, targetPool) : undefined;
    }
    case 'war_base_reach':
      return reachTarget(world, defs, actor, targetPool) ? selfInput(abilityId, targetPool) : undefined;
    case 'war_base_iron_front':
      return enemiesInRange(world, actor, 4, targetPool).length >= 2 ? selfInput(abilityId, targetPool) : undefined;
    case 'rog_base_interrupt': {
      const target = castingTarget(world, defs, actor, abilityId, targetPool);
      return target ? targetedInput(world, defs, actor, def, target, targetPool) : undefined;
    }
    case 'rog_base_killchain': {
      const state = baseKitState(actor);
      const target = pendingTarget(world, actor, state?.killChainTargetId, state?.killChainUntilMs, 2.0, targetPool);
      return target ? targetedInput(world, defs, actor, def, target, targetPool) : undefined;
    }
    case 'rog_base_flurry': {
      const basic = basicDef(defs, actor);
      return basic && enemiesInRange(world, actor, basic.range ?? 2, targetPool).length > 0
        ? selfInput(abilityId, targetPool) : undefined;
    }
    case 'mag_base_timelock': {
      const nearby = enemiesInRange(world, actor, 4, targetPool);
      return nearby.length >= 2 || nearby.some(enemyIsCasting) ? selfInput(abilityId, targetPool) : undefined;
    }
    case 'dem_base_roar':
      return enemiesInRange(world, actor, 4, targetPool).length >= 2 ? selfInput(abilityId, targetPool) : undefined;
    case 'dem_base_counter': {
      const state = baseKitState(actor);
      const target = pendingTarget(world, actor, state?.counterTargetId, state?.counterUntilMs, def.range ?? 2.1, targetPool);
      return target ? targetedInput(world, defs, actor, def, target, targetPool) : undefined;
    }
    case 'dem_base_chaos':
      return enemiesInRange(world, actor, 4, targetPool).length >= 2 ? selfInput(abilityId, targetPool) : undefined;
    default:
      return undefined;
  }
}

function planBaseBinding(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  binding: HeroAbilityDefinition,
  targetPool?: readonly string[],
): HeroAbilityPlanEntry {
  const def = registeredDef(defs, actor, binding.abilityId);
  const progression = actor.components.heroProgression;
  const level = progression?.abilityLevels[binding.abilityId] ?? 0;
  const base: HeroAbilityPlanEntry = {
    actorId: actor.id,
    abilityId: binding.abilityId,
    kitId: binding.baseKitId ?? '',
    slot: binding.slot as 'short' | 'ultimate',
    priority: binding.priority ?? 0,
    combat: binding.combat !== false && def !== undefined,
    ...(progression ? { level, effectiveLevel: level } : {}),
    status: 'ready',
  };
  if (!def || binding.combat === false) return { ...base, status: 'metadata-only', reason: 'combat definition is not registered' };
  if (!unlocked(actor, binding.abilityId)) return { ...base, status: 'trigger-not-met', reason: 'base-kit tier is locked' };
  if (abilityCooldownRemaining(actor, binding.abilityId, world.timeMs) > 0
    || (actor.components.heroAbilities?.triggerCooldowns?.[binding.abilityId] ?? 0) > world.timeMs) {
    return { ...base, status: 'cooldown', reason: 'base-kit ability or trigger cooldown is active' };
  }
  if (EVENT_DRIVEN.has(binding.abilityId)) {
    return { ...base, status: 'trigger-not-met', reason: 'event-driven automatic reaction' };
  }
  if (def.autoCast !== true) return { ...base, status: 'not-auto-cast', reason: 'base-kit ability is not automatic' };
  const input = triggerInput(world, defs, actor, binding.abilityId, targetPool);
  if (!input) return { ...base, status: 'trigger-not-met', reason: 'base-kit trigger is not met' };
  return {
    ...base,
    input,
    ...(typeof input !== 'string' && input.targetId ? { targetId: input.targetId } : {}),
  };
}

/** Always-on passive cooldown rules, advanced by the fixed simulation step. */
export function tickBaseKitPassives(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  dtMs: number,
  targetPool?: readonly string[],
): void {
  const kit = kitFor(actor, defs);
  if (!kit || !isAlive(actor) || !(dtMs > 0)) return;
  const basicId = basicAbilityForClass(actor);
  const readyAt = basicId ? actor.components.abilities?.cooldowns?.[basicId] : undefined;
  if (!basicId || readyAt === undefined || readyAt <= world.timeMs) return;
  const heroClass = actor.components.heroAbilities?.heroClass;
  let refundPerSecond = 0;
  if (heroClass === 'warrior' && Math.hypot(actor.vel.x, actor.vel.y) > 1e-6) {
    refundPerSecond = HERO_BASE_KIT_BALANCE.warrior.motionCooldownRefundPerSecond;
  } else if (heroClass === 'demonologist'
    && enemiesInRange(world, actor, 4, targetPool).some(enemyIsCasting)) {
    refundPerSecond = HERO_BASE_KIT_BALANCE.demonologist.dreadCooldownRefundPerSecond;
  }
  if (refundPerSecond <= 0) return;
  const remaining = readyAt - world.timeMs;
  const nextReadyAt = Math.max(
    world.timeMs, readyAt - remaining * refundPerSecond * (dtMs / 1000),
  );
  setAbilityCooldown(actor, basicId, nextReadyAt);
  noteBasicCooldownRefund(actor, readyAt - nextReadyAt);
}

/** Plan the three non-passive base-kit abilities in stable priority order. */
export function planBaseKitAbilities(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  targetPool?: readonly string[],
): HeroAbilityPlanEntry[] {
  const kit = kitFor(actor, defs);
  if (!kit || !isAlive(actor) || isStunned(actor) || actor.components.abilities?.cast) return [];
  return (defs.heroAbilities ?? [])
    .filter((binding) => binding.baseKitId === kit.id && (binding.slot === 'short' || binding.slot === 'ultimate'))
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || a.abilityId.localeCompare(b.abilityId))
    .map((binding) => planBaseBinding(world, defs, actor, binding, targetPool));
}

function setReactionBasicCooldown(world: World, defs: DefinitionSet, actor: Actor): void {
  const id = basicAbilityForClass(actor);
  const def = id ? registeredDef(defs, actor, id) : undefined;
  if (id && def) {
    setAbilityCooldown(actor, id, world.timeMs + (def.cooldownMs ?? 0));
    clearBasicCooldownRefund(actor);
  }
}

/** Side effects that belong to an accepted planned base-kit activation. */
export function afterBaseKitActivation(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  actor: Actor,
  abilityId: string,
  input?: AbilityActionInput,
): void {
  const state = baseKitState(actor, true)!;
  const now = world.timeMs;
  const targetPool = typeof input === 'object' ? input.targetPool : undefined;
  switch (abilityId) {
    case 'war_base_reach':
      state.reachReady = true;
      state.reachUntilMs = now + 1200;
      break;
    case 'war_base_turn':
    case 'rog_base_killchain':
    case 'dem_base_counter':
      setReactionBasicCooldown(world, defs, actor);
      if (abilityId === 'rog_base_killchain') delete state.killChainTargetId;
      if (abilityId === 'dem_base_counter') delete state.counterTargetId;
      break;
    case 'mag_base_reserve':
      state.reserveReady = true;
      state.reserveUntilMs = now + HERO_BASE_KIT_BALANCE.mage.reserveDurationMs;
      break;
    case 'mag_base_timelock': {
      const targets = enemiesInRange(world, actor, 4, targetPool);
      for (const target of targets) applyCastPause(target, now, HERO_BASE_KIT_BALANCE.mage.timelockPauseMs);
      break;
    }
    case 'dem_base_roar': {
      const targets = enemiesInRange(world, actor, 4, targetPool);
      for (const target of targets) {
        applyCastInterrupt(target, now, 250);
        applyCastFear(target, now, HERO_BASE_KIT_BALANCE.demonologist.fearDurationMs);
        pipeline.resolveEvent(world, statusApplyEvent({
          sourceId: actor.id, targetId: target.id, statusId: 'dem_base_fear', abilityId,
        }));
      }
      break;
    }
    default:
      break;
  }
}

function frontArcTarget(
  world: World,
  actor: Actor,
  basic: AbilityDef | undefined,
  targetPool: readonly string[] | undefined,
  excluded: readonly string[],
): Actor | undefined {
  const facingLength = Math.hypot(actor.facing.x, actor.facing.y);
  if (facingLength <= 1e-9) return undefined;
  const fx = actor.facing.x / facingLength;
  const fy = actor.facing.y / facingLength;
  const radius = basic?.areaRadius ?? basic?.range ?? 2.4;
  const minDot = Math.cos((HERO_BASE_KIT_BALANCE.warrior.ironFrontArcDeg * Math.PI) / 360);
  const visibleDef = basic ? { ...basic, range: radius, requireLineOfSight: true } : undefined;
  return enemiesInRange(world, actor, radius, targetPool)
    .filter((candidate) => !excluded.includes(candidate.id))
    .filter((candidate) => {
      const dx = candidate.pos.x - actor.pos.x;
      const dy = candidate.pos.y - actor.pos.y;
      const length = Math.hypot(dx, dy);
      return length > 1e-9 && (dx / length) * fx + (dy / length) * fy >= minDot - 1e-9
        && (!visibleDef || automaticAbilityTarget(
          world, actor, visibleDef, undefined, targetPool, candidate.id,
        ) !== undefined);
    })[0];
}

function handleRogueCombo(
  world: World,
  pipeline: CombatPipeline,
  source: Actor,
  target: Actor,
): void {
  const state = baseKitState(source, true)!;
  if (state.basicCastAbilityId !== 'rog_basic_dual_slash' || state.comboResetCastSerial === state.basicSerial) return;
  if (state.comboTargetId !== target.id) {
    state.comboTargetId = target.id;
    state.comboHits = 0;
  }
  if (state.comboHits >= HERO_BASE_KIT_BALANCE.rogue.comboCap) {
    state.comboResetCastSerial = state.basicSerial;
    state.comboHits = 0;
    delete state.comboTargetId;
    if (isAlive(target)) {
      pipeline.resolveEvent(world, damageEvent({
        sourceId: source.id, targetId: target.id, damageType: 'physical', amount: 14,
        abilityId: 'rog_base_combo',
      }));
    }
    return;
  }
  state.comboHits += 1;
}

function handleIronFront(
  world: World,
  pipeline: CombatPipeline,
  source: Actor,
): void {
  if (!isBaseKitLoadout(source) || !hasBaseKitStatus(source, 'war_base_iron_front')) return;
  const state = baseKitState(source, true)!;
  if (state.basicCastAbilityId !== 'war_basic_cleave' || state.ironFrontCastSerial === state.basicSerial) return;
  if (state.basicHitCount <= 0) return;
  state.ironFrontCastSerial = state.basicSerial;
  const defs = pipeline.definitions;
  const rawBasic = defs ? basicDef(defs, source) : undefined;
  const basic = rawBasic ? resolveBaseKitBasicAbility(source, rawBasic.id, rawBasic) : undefined;
  const candidate = frontArcTarget(
    world, source, basic, state.basicTargetPool,
    [...state.basicCastTargetIds, ...state.basicHitTargetIds],
  );
  if (!candidate) return;
  const result = pipeline.resolveEvent(world, damageEvent({
    sourceId: source.id, targetId: candidate.id, damageType: 'physical',
    amount: HERO_BASE_KIT_BALANCE.warrior.ironFrontBonusDamage, abilityId: 'war_base_iron_front',
  }));
  if (result.kind === 'damage' && result.dealt > 0 && basic?.knockback) {
    applyKnockback(world, {
      sourceId: source.id, targetId: candidate.id,
      distance: basic.knockback.distance, durationMs: basic.knockback.durationMs,
    });
  }
}

function handleMageCharge(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  source: Actor,
  target: Actor,
): void {
  if (!kitFor(source, defs)) return;
  const state = baseKitState(source, true)!;
  if (state.basicCastAbilityId !== 'mag_basic_arcane_bolt') return;
  if (state.chargeReady) {
    state.chargeReady = false;
    state.arcaneCharges = 0;
    const readyAt = source.components.abilities?.cooldowns?.mag_basic_arcane_bolt ?? world.timeMs;
    const nextReadyAt = Math.max(
      world.timeMs, readyAt - HERO_BASE_KIT_BALANCE.mage.chargeCooldownRefundMs,
    );
    setAbilityCooldown(source, 'mag_basic_arcane_bolt', nextReadyAt);
    noteBasicCooldownRefund(source, readyAt - nextReadyAt);
    if (isAlive(target)) {
      pipeline.resolveEvent(world, damageEvent({
        sourceId: source.id, targetId: target.id, damageType: 'magical',
        amount: HERO_BASE_KIT_BALANCE.mage.chargedBonusDamage, abilityId: 'mag_base_charge',
      }));
    }
    return;
  }
  state.arcaneCharges = Math.min(HERO_BASE_KIT_BALANCE.mage.chargeCap, state.arcaneCharges + 1);
  if (state.arcaneCharges >= HERO_BASE_KIT_BALANCE.mage.chargeCap) state.chargeReady = true;
}

function handleKillChain(
  world: World,
  source: Actor,
  target: Actor,
): void {
  if (isAlive(target)) return;
  const state = baseKitState(source, true)!;
  if (state.basicCastAbilityId !== 'rog_basic_dual_slash' || state.killChainCastSerial === state.basicSerial) return;
  const candidate = enemiesInRange(world, source, 2.0, state.basicTargetPool)
    .find((enemy) => enemy.id !== target.id);
  if (!candidate) return;
  state.killChainCastSerial = state.basicSerial;
  state.killChainTargetId = candidate.id;
  state.killChainUntilMs = world.timeMs + 1500;
}

function handleBasicHit(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  source: Actor,
  target: Actor,
  abilityId: string | undefined,
): void {
  if (!isBaseKitLoadout(source) || abilityId !== basicAbilityForClass(source)) return;
  const state = baseKitState(source, true)!;
  state.basicHitCount += 1;
  if (!state.basicHitTargetIds.includes(target.id)) state.basicHitTargetIds.push(target.id);
  if (source.components.heroAbilities?.heroClass === 'rogue') {
    handleRogueCombo(world, pipeline, source, target);
    handleKillChain(world, source, target);
  } else if (source.components.heroAbilities?.heroClass === 'mage') {
    handleMageCharge(world, defs, pipeline, source, target);
  }
}

function handleEnemyMiss(world: World, source: Actor, target: Actor): void {
  if (source.team !== 'enemy' || target.team !== 'player'
    || target.components.heroAbilities?.heroClass !== 'demonologist' || !isBaseKitLoadout(target)) return;
  const state = baseKitState(target, true)!;
  state.counterTargetId = source.id;
  state.counterUntilMs = world.timeMs + 1500;
}

function handleDamage(
  world: World,
  pipeline: CombatPipeline,
  event: Parameters<NonNullable<CombatPipeline['afterDamage']>>[2],
  result: Parameters<NonNullable<CombatPipeline['afterDamage']>>[3],
): void {
  const defs = pipeline.definitions;
  const source = world.actors.get(event.sourceId);
  const target = world.actors.get(event.targetId);
  if (!defs || !source || !target) return;
  if (isBaseKitLoadout(source) && event.abilityId === basicAbilityForClass(source)) {
    const state = baseKitState(source, true)!;
    if (!state.basicCastTargetIds.includes(target.id)) state.basicCastTargetIds.push(target.id);
  }
  if (result.dealt > 0 && isBaseKitLoadout(source)) {
    handleBasicHit(world, defs, pipeline, source, target, event.abilityId);
    if (event.abilityId === 'rog_base_interrupt' && result.dealt > 0) {
      applyCastInterrupt(target, world.timeMs, 250);
    }
    if (event.abilityId === 'dem_base_counter' && result.dealt > 0) {
      applyCastFear(target, world.timeMs, HERO_BASE_KIT_BALANCE.demonologist.fearDurationMs);
    }
  }
  if (result.dealt > 0 && isBaseKitLoadout(target) && source.team === 'enemy'
    && target.components.heroAbilities?.heroClass === 'mage') {
    const state = baseKitState(target, true)!;
    if (state.arcaneCharges > 0 && activateEventBuff(
      world, defs, pipeline, target, 'mag_base_reserve', 'mag_base_reserve',
    )) {
      state.reserveReady = true;
      state.reserveUntilMs = world.timeMs + HERO_BASE_KIT_BALANCE.mage.reserveDurationMs;
    }
  }
  if (result.dealt === 0 && isDodgeInvulnerable(target, world.timeMs)) handleEnemyMiss(world, source, target);
}

function tryProjectileBarrier(
  world: World,
  pipeline: CombatPipeline,
  projectile: ProjectileInstance,
  target: Actor,
): boolean {
  const defs = pipeline.definitions;
  if (!defs || projectile.sourceTeam !== 'enemy' || target.team !== 'player'
    || target.components.heroAbilities?.heroClass !== 'mage' || !isBaseKitLoadout(target)) return false;
  return activateEventBuff(world, defs, pipeline, target, 'mag_base_barrier', 'mag_base_barrier');
}

function afterStatusApply(
  world: World,
  pipeline: CombatPipeline,
  event: Parameters<NonNullable<CombatPipeline['afterStatusApply']>>[2],
  result: Parameters<NonNullable<CombatPipeline['afterStatusApply']>>[3],
): void {
  if (event.statusId !== 'dem_base_fear' || !result.applied) return;
  const target = world.actors.get(event.targetId);
  if (!target || target.team !== 'enemy') return;
  const duration = event.duration
    ?? pipeline.definitions?.statuses.tryGet(event.statusId)?.durationMs
    ?? HERO_BASE_KIT_BALANCE.demonologist.fearDurationMs;
  applyCastFear(target, world.timeMs, duration);
}

/** Install scene-level hooks without making the generic combat engine game-aware. */
export function installBaseKitPipelineHooks(pipeline: CombatPipeline): void {
  if (installedPipelines.has(pipeline)) return;
  installedPipelines.add(pipeline);
  pipeline.afterDamage = (world, pipe, event, result) => handleDamage(world, pipe, event, result);
  pipeline.afterDirectCast = (world, pipe, caster, def) => {
    if (def.id === 'war_basic_cleave' && pipe.definitions) handleIronFront(world, pipe, caster);
  };
  pipeline.afterStatusApply = (world, pipe, event, result) => afterStatusApply(world, pipe, event, result);
  pipeline.beforeProjectileHit = (world, pipe, projectile, target) => tryProjectileBarrier(world, pipe, projectile, target);
  pipeline.afterProjectileMiss = (world, pipe, projectile, target) => {
    const source = world.actors.get(projectile.sourceId);
    if (source && projectile.targetId === target.id) handleEnemyMiss(world, source, target);
  };
  pipeline.onEnemyMiss = (world, _pipe, source, target) => handleEnemyMiss(world, source, target);
}
