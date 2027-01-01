// Full combat-actor encounters owned by enemy bosses.
//
// These are not finite minion pulses: each spawned unlock mob/elite keeps its own
// ActorDef, ability AI, HP, statuses and save state. The ordinary minionSpawn event
// reserves the deterministic id; the content step materializes the actual actor.

import type { ActorDef, DefinitionSet, EnemyKitDef } from '../core/definitions.js';
import type { CombatPipeline } from '../core/combat-contracts.js';
import { isEnemyCombatKind } from '../core/types.js';
import { createActor, createEnemyAiComponent, isAlive, type Actor } from './actor.js';
import { addActor, removeActor, type World } from './world.js';
import { summonCapReached } from './summons.js';

export function ensureEnemyAiComponent(actor: Actor, defs: DefinitionSet): Actor['components']['enemyAI'] {
  const def = defs.actors.tryGet(actor.defId);
  if ((def?.enemyKit || def?.ai?.profile === 'abilities') && !actor.components.enemyAI) {
    actor.components.enemyAI = createEnemyAiComponent();
  }
  return actor.components.enemyAI;
}

function clampSpawnPosition(world: World, pos: { x: number; y: number }, radius: number): { x: number; y: number } {
  const minX = world.bounds.minX + radius;
  const maxX = world.bounds.maxX - radius;
  const minY = world.bounds.minY + radius;
  const maxY = world.bounds.maxY - radius;
  return {
    x: minX > maxX ? (world.bounds.minX + world.bounds.maxX) / 2 : Math.max(minX, Math.min(maxX, pos.x)),
    y: minY > maxY ? (world.bounds.minY + world.bounds.maxY) / 2 : Math.max(minY, Math.min(maxY, pos.y)),
  };
}

export interface EncounterSpawnOptions {
  /** Stable ability/wave identity used by an explicitly authored active-summon cap. */
  abilityId?: string;
  /** Optional per-owner active-summon cap; absent leaves boss waves unlimited. */
  summonCap?: number;
}

/** Spawn one full enemy/elite actor, respecting the release encounter budget. */
export function spawnEncounterMob(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  owner: Actor,
  defId: string,
  options: EncounterSpawnOptions = {},
): Actor | undefined {
  const def = defs.actors.tryGet(defId);
  if (!def || def.team !== 'enemy' || !isEnemyCombatKind(def.kind)) return undefined;
  const abilityId = options.abilityId
    ?? (options.summonCap !== undefined ? 'encounter' : undefined);
  if (abilityId !== undefined
    && summonCapReached(world, owner.id, abilityId, options.summonCap)) return undefined;
  if (world.enemySpawnLimit !== undefined && (world.enemySpawned ?? 0) >= world.enemySpawnLimit) return undefined;

  const angle = world.rng.range(0, Math.PI * 2);
  const distance = world.rng.range(2.5, 4.5);
  const pos = clampSpawnPosition(world, {
    x: owner.pos.x + Math.cos(angle) * distance,
    y: owner.pos.y + Math.sin(angle) * distance,
  }, def.radius);
  const reserved = pipeline.resolveEvent(world, {
    kind: 'minionSpawn', sourceId: owner.id, minionDefId: defId, pos,
  });
  if (reserved.kind !== 'spawn') return undefined;

  const actor = createActor({ id: reserved.spawnedId, def, pos: reserved.pos });
  const ownerState = owner.components.enemyAI;
  const ownerDef = defs.actors.tryGet(owner.defId);
  // Room difficulty scales the owner's live max HP. Derive the same multiplier for
  // its full encounter adds, while retaining the serialized fallback for old saves.
  const hpMultiplier = ownerDef
    ? owner.maxHp / Math.max(1, ownerDef.maxHp)
    : ownerState?.hpMultiplier ?? 1;
  actor.maxHp = def.maxHp * hpMultiplier;
  actor.hp = actor.maxHp;
  const state = ensureEnemyAiComponent(actor, defs)
    ?? (abilityId !== undefined ? createEnemyAiComponent() : undefined);
  if (state) {
    actor.components.enemyAI = state;
    state.hpMultiplier = hpMultiplier;
    state.ownerId = owner.id;
    if (abilityId !== undefined) state.summonAbilityId = abilityId;
  }
  addActor(world, actor);
  if (world.enemySpawnLimit !== undefined) world.enemySpawned = (world.enemySpawned ?? 0) + 1;
  return actor;
}

function chooseWaveDefIds(world: World, kit: EnemyKitDef): string[] {
  const summons = kit.bossSummons;
  if (!summons) return [];
  const pool = [...summons.mobDefIds];
  const count = Math.min(summons.count, pool.length);
  const chosen: string[] = [];
  // Partial Fisher–Yates gives two distinct candidates without replacement.
  for (let index = 0; index < count; index += 1) {
    const next = index + world.rng.int(pool.length - index);
    [pool[index], pool[next]] = [pool[next], pool[index]];
    chosen.push(pool[index]);
  }
  return chosen;
}

/** Number of living full encounter adds owned by a boss (used by pattern AI). */
export function countEncounterAdds(world: World, ownerId: string): number {
  let count = 0;
  for (const actor of world.actors.values()) {
    if (isAlive(actor) && actor.components.enemyAI?.ownerId === ownerId) count += 1;
  }
  return count;
}

/** Drop scene target references whose actor was removed from the live world. */
export function pruneRemovedTargets(targets: Actor[], world: World): void {
  for (let index = targets.length - 1; index >= 0; index -= 1) {
    if (world.actors.get(targets[index].id) !== targets[index]) targets.splice(index, 1);
  }
}

/** Remove all full encounter adds owned by one boss (used by fight reset/leash). */
export function clearEncounterAdds(world: World, ownerId: string): void {
  for (const actor of [...world.actors.values()]) {
    if (actor.components.enemyAI?.ownerId === ownerId) removeActor(world, actor.id);
  }
}

export interface EnemyEncounterAIOptions {
  /** False reaps adds whose owner is missing/dead without advancing HP thresholds. */
  allowSummons?: boolean;
}

/**
 * Advance HP-threshold summons. A wave is completed only after both selected actors
 * spawn; a full spawn cap leaves the remaining id pending instead of losing the wave.
 */
export function tickEnemyEncounterAI(
  world: World,
  defs: DefinitionSet,
  pipeline: CombatPipeline,
  options: EnemyEncounterAIOptions = {},
): Actor[] {
  // Full encounter mobs are actors rather than finite SummonInstance records. Match
  // the existing summon lifecycle: they leave with their owning boss.
  for (const actor of [...world.actors.values()]) {
    const ownerId = actor.components.enemyAI?.ownerId;
    if (!ownerId) continue;
    const owner = world.actors.get(ownerId);
    if (!owner || !isAlive(owner)) removeActor(world, actor.id);
  }
  const spawned: Actor[] = [];
  if (options.allowSummons === false) return spawned;
  for (const actor of [...world.actors.values()]) {
    if (!isAlive(actor) || actor.kind !== 'boss') continue;
    const def = defs.actors.tryGet(actor.defId);
    const kit = def?.enemyKit;
    const summons = kit?.bossSummons;
    if (!kit || !summons) continue;
    const state = ensureEnemyAiComponent(actor, defs);
    if (!state) continue;
    const step = summons.hpStepFraction;
    const lostFraction = Math.max(0, 1 - actor.hp / Math.max(1, actor.maxHp));
    const due = Math.floor((lostFraction + 1e-9) / step);
    let targetWaves = Math.max(state.summonWavesTriggered, due);
    // Finish a wave that already started even if healing moved the boss back above
    // its threshold while the spawn cap was full.
    if (state.pendingSummonDefIds.length > 0) targetWaves = Math.max(targetWaves, state.summonWavesTriggered + 1);

    while (state.summonWavesTriggered < targetWaves) {
      if (state.pendingSummonDefIds.length === 0) {
        state.pendingSummonDefIds = chooseWaveDefIds(world, kit);
      }
      const defId = state.pendingSummonDefIds[0];
      if (!defId) break;
      const mob = spawnEncounterMob(world, defs, pipeline, actor, defId, summons.summonCap !== undefined
        ? { abilityId: 'bossSummons', summonCap: summons.summonCap }
        : {});
      if (!mob) {
        // A missing definition is content corruption; do not loop forever. A spawn
        // cap, in contrast, leaves the id pending for a later tick.
        if (!defs.actors.has(defId)) state.pendingSummonDefIds.shift();
        break;
      }
      state.pendingSummonDefIds.shift();
      spawned.push(mob);
      if (state.pendingSummonDefIds.length === 0) state.summonWavesTriggered += 1;
    }
  }
  return spawned;
}
