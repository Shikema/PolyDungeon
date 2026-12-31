// game/debug-content.ts
// Browser/debug-only content spawning. Gameplay still uses the ordinary actor and
// summon pipelines; this module only supplies a deterministic debug entry point.

import { createActor, isAlive } from '../engine/sim/actor.js';
import { addActor, allocateSpawnId } from '../engine/sim/world.js';
import { chunkAt, chunkBounds } from '../engine/sim/chunks.js';
import { spawnSummons } from '../engine/sim/summons.js';
import { MANUAL_SCENE_ID } from './content/scenes.js';
import {
  currentWorldScene,
  ensureSceneAiController,
  updateWorldChunks,
  type WorldSceneInstance,
  type WorldSession,
} from './world.js';

export interface DebugSummonResult {
  ok: boolean;
  id?: string;
  reason?: string;
}

function clampSpawnPosition(
  session: WorldSession,
  instance: WorldSceneInstance,
  radius: number,
): { x: number; y: number } {
  const angle = (instance.targets.length % 8) * (Math.PI / 4);
  const distance = 3;
  const bounds = instance.world.bounds;
  // Keep the debug spawn in the player's loaded chunk, including when tests use
  // chunkRadius=0. Otherwise the next chunk tick could immediately suspend it.
  const playerChunk = chunkAt(instance.chunks, session.player.pos);
  const area = chunkBounds(instance.chunks, playerChunk.id);
  const minX = Math.max(bounds.minX + radius, area.minX + radius);
  const maxX = Math.min(bounds.maxX - radius, area.maxX - radius);
  const minY = Math.max(bounds.minY + radius, area.minY + radius);
  const maxY = Math.min(bounds.maxY - radius, area.maxY - radius);
  return {
    x: minX <= maxX ? Math.min(maxX, Math.max(minX, session.player.pos.x + Math.cos(angle) * distance)) : (area.minX + area.maxX) / 2,
    y: minY <= maxY ? Math.min(maxY, Math.max(minY, session.player.pos.y + Math.sin(angle) * distance)) : (area.minY + area.maxY) / 2,
  };
}

function registerActor(
  session: WorldSession,
  instance: WorldSceneInstance,
  actorId: string,
): void {
  const actor = instance.world.actors.get(actorId);
  if (!actor) return;
  ensureSceneAiController(instance, actor);
  if (!instance.targets.includes(actor)) instance.targets.push(actor);
  if (!session.targets.includes(actor)) session.targets.push(actor);
  if (!instance.actorOrder.includes(actorId)) instance.actorOrder.push(actorId);
}

/**
 * Summon an existing enemy definition next to the player in the manual range.
 * Ordinary enemies are materialized directly; minions/deployables/hazards go through
 * spawnSummons so their existing behavior and lifecycle registry remain authoritative.
 */
export function summonDebugActor(session: WorldSession, defId: string): DebugSummonResult {
  const instance = currentWorldScene(session);
  if (instance.def.id !== MANUAL_SCENE_ID || instance.field) {
    return { ok: false, reason: 'debug summons are only available in the manual test range' };
  }
  const def = instance.defs.actors.tryGet(defId);
  if (!def || def.team !== 'enemy') {
    return { ok: false, reason: `unknown enemy definition '${defId}'` };
  }
  const pos = clampSpawnPosition(session, instance, def.radius);
  const isSummon = def.kind === 'minion' || def.kind === 'deployable' || def.kind === 'hazard';

  if (!isSummon) {
    const id = allocateSpawnId(instance.world, defId);
    const actor = createActor({ id, def, pos });
    addActor(instance.world, actor);
    registerActor(session, instance, id);
    updateWorldChunks(session);
    return { ok: true, id };
  }

  // A summoned actor needs a living owner in the active world. Prefer the boss
  // entity, then an ordinary enemy; the player is only a debug-owner fallback
  // when every enemy is suspended or dead. This does not change the summon's team.
  const boss = [...instance.world.actors.values()].find((actor) => actor.kind === 'boss' && isAlive(actor));
  const enemy = [...instance.world.actors.values()].find((actor) => actor.team === 'enemy' && actor.kind === 'enemy' && isAlive(actor));
  const owner = boss ?? enemy ?? (isAlive(session.player) ? session.player : undefined);
  if (!owner) return { ok: false, reason: 'no living debug summon owner' };

  const ids = spawnSummons(
    instance.world,
    instance.defs,
    instance.pipe,
    session.player.pos,
    owner.id,
    [{ defId, count: 1, offsets: [{ x: pos.x - session.player.pos.x, y: pos.y - session.player.pos.y }] }],
  );
  if (ids.length === 0) return { ok: false, reason: `could not summon '${defId}'` };
  for (const id of ids) registerActor(session, instance, id);
  updateWorldChunks(session);
  return { ok: true, id: ids[0] };
}
