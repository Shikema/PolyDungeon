// Enemy-only automatic ability AI.
//
// Pattern-AI actors keep using BossController. Actors that explicitly opt into
// `ai.profile: 'abilities'` use ActorDef.abilityIds through the shared ability
// runtime. Bosses may additionally opt into a hybrid patternPool; the map adapter
// owns that controller separately. This module owns only ability decisions.

import type { AbilityDef, DefinitionSet } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import { createEnemyAiComponent, isAlive, type Actor, type EnemyAiComponent } from './actor.js';
import type { World } from './world.js';
import { dist } from '../core/math.js';
import { isDodgeActive } from './dodge.js';
import {
  abilityCooldownRemaining,
  automaticAbilityTarget,
  automaticSupportTarget,
  requestAutoCast,
  type AbilityActivationResult,
} from './abilities.js';
import type { AbilityActionInput } from './input.js';
import { countEncounterAdds, ensureEnemyAiComponent } from './encounter.js';
import { tauntedLivingPlayer } from './targeting.js';
import { castBlocked } from './cast-control.js';

function isAbilityEnemy(actor: Actor): boolean {
  // Minions are eligible only when their own definition explicitly opts into
  // `ai.profile: 'abilities'` below. This permits summoned mobs to summon in turn
  // without giving ordinary minions a new AI behavior by default.
  return actor.team === 'enemy'
    && (actor.kind === 'enemy' || actor.kind === 'boss' || actor.kind === 'elite' || actor.kind === 'minion');
}

function nearestPlayer(world: World, actor: Actor): Actor | undefined {
  // Keep the ordinary nearest-player fallback. Pursuit priority is applied by the
  // shared target resolver only among targets that pass range and line-of-sight;
  // an out-of-range taunted player must not suppress every other valid action.
  let best: Actor | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of world.actors.values()) {
    if (!isAlive(candidate) || candidate.team !== 'player') continue;
    const distance = dist(actor.pos, candidate.pos);
    if (distance < bestDistance - 1e-9
      || (Math.abs(distance - bestDistance) <= 1e-9 && best !== undefined && candidate.id < best.id)) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function pointPlayer(
  world: World,
  actor: Actor,
  ability: AbilityDef,
): Actor | undefined {
  const players = [...world.actors.values()]
    .filter((candidate) => isAlive(candidate) && candidate.team === 'player')
    .sort((a, b) => dist(actor.pos, a.pos) - dist(actor.pos, b.pos) || a.id.localeCompare(b.id));
  const pursuit = tauntedLivingPlayer(world, actor);
  const ordered = pursuit
    ? [pursuit, ...players.filter((candidate) => candidate.id !== pursuit.id)]
    : players;
  // Validate each explicit candidate with the same range/LOS path as a normal
  // nearestEnemy cast. This lets an out-of-range pursuit fall back to a valid mob.
  for (const candidate of ordered) {
    const selected = automaticAbilityTarget(
      world,
      actor,
      { ...ability, targeting: 'nearestEnemy' },
      undefined,
      undefined,
      candidate.id,
    );
    if (selected) return candidate;
  }
  return undefined;
}

function actionFor(
  world: World,
  actor: Actor,
  ability: AbilityDef,
  player: Actor | undefined,
): AbilityActionInput | undefined {
  const mode = ability.targeting ?? 'nearestEnemy';
  if (mode === 'self') return ability.id;
  if (!player) {
    // A pure summon can still answer an empty arena; offensive abilities need a
    // real primary target and remain gated by the normal range/LOS checks.
    if (ability.summon?.length && ability.baseAmount === 0) {
      return { abilityId: ability.id, targetPos: { ...actor.pos } };
    }
    return undefined;
  }
  const pointTarget = mode === 'point' ? pointPlayer(world, actor, ability) : player;
  if (mode === 'point' && !pointTarget) return undefined;
  const selected = automaticAbilityTarget(
    world,
    actor,
    ability,
    mode === 'point' && pointTarget ? pointTarget.pos : undefined,
  );
  if (!selected) return undefined;
  if (mode === 'point') return { abilityId: ability.id, targetPos: { ...selected.pos } };
  if (selected.target && selected.target.id !== actor.id) {
    return { abilityId: ability.id, targetId: selected.target.id };
  }
  return ability.id;
}

function abilitySlot(defs: DefinitionSet, abilityId: string): 'short' | 'ultimate' | undefined {
  for (const kit of defs.heroKits ?? []) {
    if (kit.ultimateId === abilityId) return 'ultimate';
    if (kit.shortIds.some((id) => id === abilityId)) return 'short';
  }
  return undefined;
}

function hasDirectEffect(ability: AbilityDef): boolean {
  return ability.attackType === 'projectile'
    || ability.baseAmount > 0
    || (ability.appliesStatusIds?.length ?? 0) > 0
    || (ability.removeStatusIds?.length ?? 0) > 0
    || ability.knockback !== undefined
    || ability.pull !== undefined
    || (ability.summon?.length ?? 0) > 0
    || (ability.selfDamageFraction ?? 0) > 0;
}

function rangeScore(ability: AbilityDef, player: Actor | undefined, actor: Actor): number {
  if (!player) return 1;
  const hasPrimaryOffense = ability.attackType === 'projectile'
    || ability.baseAmount > 0
    || (ability.appliesStatusIds?.length ?? 0) > 0
    || (ability.removeStatusIds?.length ?? 0) > 0
    || ability.knockback !== undefined
    || ability.pull !== undefined;
  // Summons and pure allied support do not need a hero in range. Their own ally
  // targeting/range checks remain authoritative in automaticSupportTarget/cast.
  if (!hasPrimaryOffense) return 1;
  const distance = dist(actor.pos, player.pos);
  const selfCentred = ability.targeting === 'self';
  const max = selfCentred
    ? (ability.areaRadius ?? ability.range ?? 0) + player.radius
    : ability.range ?? Number.POSITIVE_INFINITY;
  const min = ability.attackType === 'melee' ? 0 : selfCentred ? 0 : 1.5;
  if (!Number.isFinite(max)) return 1;
  if (distance < min) return Math.max(0, 1 - (min - distance) / Math.max(1, min));
  if (distance > max) return Math.max(0, 1 - (distance - max) / Math.max(1, max));
  return 1;
}

function ultimateAllowed(actor: Actor, player: Actor | undefined, defs: DefinitionSet, ability: AbilityDef): boolean {
  if (abilitySlot(defs, ability.id) !== 'ultimate' || actor.kind === 'enemy') return true;
  const bossHp = actor.hp / Math.max(1, actor.maxHp);
  const playerHp = player ? player.hp / Math.max(1, player.maxHp) : 1;
  const playerDisabled = player !== undefined
    && (player.components.statuses?.some((status) => status.remainingMs > 0 && status.modifiers?.speedMult === 0) ?? false);
  // Ultimate is a situation answer, not the first ready button in the allow-list.
  return bossHp <= 0.65 || playerHp <= 0.35 || playerDisabled;
}

function addsFor(actor: Actor, world: World): number {
  let count = countEncounterAdds(world, actor.id);
  for (const instance of world.summons?.byId.values() ?? []) {
    if (instance.ownerId === actor.id) count += 1;
  }
  return count;
}

interface ScoredAction {
  ability: AbilityDef;
  action: AbilityActionInput;
  score: number;
}

function playerForAction(world: World, action: AbilityActionInput, fallback: Actor | undefined): Actor | undefined {
  if (typeof action !== 'string' && action.targetId) {
    return world.actors.get(action.targetId) ?? fallback;
  }
  if (typeof action !== 'string' && action.targetPos) {
    let best: Actor | undefined;
    let bestDistance = Infinity;
    for (const candidate of world.actors.values()) {
      if (!isAlive(candidate) || candidate.team !== 'player') continue;
      const distance = dist(action.targetPos, candidate.pos);
      if (distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
    }
    return best ?? fallback;
  }
  return fallback;
}

function scoreAction(
  world: World,
  defs: DefinitionSet,
  actor: Actor,
  state: EnemyAiComponent,
  ability: AbilityDef,
  player: Actor | undefined,
): ScoredAction | undefined {
  if (abilityCooldownRemaining(actor, ability.id, world.timeMs) > 0) return undefined;
  const action = actionFor(world, actor, ability, player);
  if (!action) return undefined;
  const situationPlayer = playerForAction(world, action, player);
  if (!ultimateAllowed(actor, situationPlayer, defs, ability)) return undefined;
  const supportTarget = automaticSupportTarget(world, actor, ability, defs);
  const supportAbility = (ability.healAmount ?? 0) > 0
    || (ability.cleanseStatusIds?.length ?? 0) > 0
    || (ability.selfStatusIds?.length ?? 0) > 0;
  if (ability.supportTargeting === 'nearestAlly' && supportAbility && !supportTarget && !hasDirectEffect(ability)) {
    return undefined;
  }

  const memory = state.abilityMemory;
  const slot = abilitySlot(defs, ability.id);
  let score = slot === 'ultimate' ? 1.25 : 1;
  score *= rangeScore(ability, situationPlayer, actor);
  if (score <= 0) return undefined;

  if (ability.supportTargeting === 'nearestAlly' && supportAbility) score += supportTarget ? 1.5 : -0.8;
  if (ability.summon?.length) score += addsFor(actor, world) < 2 ? 1.1 : -1.5;

  const playerHp = situationPlayer ? situationPlayer.hp / Math.max(1, situationPlayer.maxHp) : 1;
  const bossHp = actor.hp / Math.max(1, actor.maxHp);
  const playerDisabled = situationPlayer !== undefined
    && (situationPlayer.components.statuses?.some((status) => status.remainingMs > 0 && status.modifiers?.speedMult === 0) ?? false);
  const playerCasting = situationPlayer?.components.abilities?.cast !== undefined;
  const playerDodging = situationPlayer !== undefined && isDodgeActive(situationPlayer, world.timeMs);
  const control = (ability.appliesStatusIds ?? []).some((id) => ['rooted', 'frozen', 'taunted', 'webbed'].includes(id));
  if (playerDisabled) score += control ? 1.0 : 0.35;
  if (playerCasting) score += control ? 1.25 : 0.25;
  if (playerDodging) score += ability.targeting === 'point' || ability.attackType === 'projectile' ? 0.4 : 0.15;
  if (playerHp <= 0.35) score += slot === 'ultimate' ? 1.1 : (ability.hits ?? 1) > 1 ? 0.45 : 0;
  if (bossHp <= 0.35 && ability.supportTargeting === 'nearestAlly' && supportAbility) score += 0.8;
  if (situationPlayer && dist(actor.pos, situationPlayer.pos) > 8 && ability.attackType === 'projectile') score += 0.6;

  // Hard cooldowns were checked above. Recent use and immediate repeats are soft
  // penalties, while novelty makes an untouched answer attractive again.
  if (memory.recentAbilityIds.includes(ability.id)) score *= 0.3;
  if (memory.lastAbilityId === ability.id) score *= 0.05;
  const skipped = Math.min(memory.castsSince[ability.id] ?? 0, 6);
  score *= 1 + skipped * 0.12;
  score *= 0.9 + world.rng.next() * 0.2;
  return { ability, action, score };
}

export interface EnemyAbilityAIOptions {
  /** Hybrid bosses skip ability activation while a pattern telegraph owns them. */
  skipActorIds?: ReadonlySet<string>;
}

/** Start at most one ready, situation-appropriate ability per enemy per fixed tick. */
export function tickEnemyAbilityAI(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  options: EnemyAbilityAIOptions = {},
): AbilityActivationResult[] {
  const accepted: AbilityActivationResult[] = [];
  for (const actor of [...world.actors.values()]) {
    if (!isAlive(actor) || !isAbilityEnemy(actor) || actor.components.abilities?.cast) continue;
    if (castBlocked(actor, world.timeMs)) continue;
    if (options.skipActorIds?.has(actor.id)) continue;
    const actorDef = defs.actors.tryGet(actor.defId);
    if (actorDef?.ai?.profile !== 'abilities' || !actorDef.abilityIds?.length) continue;
    const state = ensureEnemyAiComponent(actor, defs) ?? createEnemyAiComponent();
    actor.components.enemyAI = state;
    const player = nearestPlayer(world, actor);
    const candidates: ScoredAction[] = [];
    for (const abilityId of actorDef.abilityIds) {
      const ability = defs.abilities.tryGet(abilityId);
      if (!ability) continue;
      const scored = scoreAction(world, defs, actor, state, ability, player);
      if (scored && scored.score > 0) candidates.push(scored);
    }
    candidates.sort((a, b) => b.score - a.score || a.ability.id.localeCompare(b.ability.id));
    for (const candidate of candidates) {
      const result = requestAutoCast(world, defs, pipeline, actor.id, candidate.action);
      if (!result.accepted) continue;
      accepted.push(result);
      break;
    }
  }
  return accepted;
}
