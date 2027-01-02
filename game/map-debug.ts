// game/map-debug.ts
// Debug-only actor materialization for the replacement map. Gameplay still uses the
// ordinary Actor, summon, AI, and combat pipelines; this module only chooses a spawn.

import { createActor, isAlive } from '../engine/sim/actor.js';
import { allocateSpawnId } from '../engine/sim/world.js';
import { getMapSegmentAt } from '../engine/sim/map.js';
import { spawnSummons } from '../engine/sim/summons.js';
import {
  addCanonicalMapActor,
  ensureCanonicalMapActors,
  registerMapTarget,
  type MapSession,
} from './map-session.js';

export interface DebugSummonResult {
  ok: boolean;
  id?: string;
  reason?: string;
}

function overlapsBody(
  pos: { x: number; y: number },
  radius: number,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return pos.x + radius > rect.minX && pos.x - radius < rect.maxX
    && pos.y + radius > rect.minY && pos.y - radius < rect.maxY;
}

function spawnPosition(session: MapSession, radius: number): { x: number; y: number } | undefined {
  const { player, world } = session;
  const bounds = world.bounds;
  const angle = (session.targets.length % 8) * (Math.PI / 4);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const a = angle + attempt * (Math.PI / 4);
    const distance = 3;
    const x = Math.min(bounds.maxX - radius, Math.max(bounds.minX + radius, player.pos.x + Math.cos(a) * distance));
    const y = Math.min(bounds.maxY - radius, Math.max(bounds.minY + radius, player.pos.y + Math.sin(a) * distance));
    const pos = { x, y };
    if (getMapSegmentAt(session.map, pos)?.kind !== 'floor') continue;
    // Check the whole body, especially the 1×1 run-room pit: a centre on a
    // neighbouring floor cell can still overlap the liquid with its radius.
    if ([...session.map.segments.values()].some((segment) => segment.kind === 'pit'
      && overlapsBody(pos, radius, segment.rect))) continue;
    if ((world.obstacles ?? []).some((obstacle) => overlapsBody(pos, radius, obstacle))) continue;
    return pos;
  }
  return undefined;
}

/** Summon an existing enemy definition in the selected test range. */
export function summonMapDebugActor(session: MapSession, defId: string): DebugSummonResult {
  if (session.activeArenaId || !session.content.debugSummons) {
    return { ok: false, reason: 'debug summons are only available in the test range' };
  }
  const def = session.defs.actors.tryGet(defId);
  if (!def || def.team !== 'enemy') return { ok: false, reason: `unknown enemy definition '${defId}'` };
  const pos = spawnPosition(session, def.radius);
  if (!pos) return { ok: false, reason: 'no safe floor near the player' };
  const isSummon = def.kind === 'minion' || def.kind === 'deployable' || def.kind === 'hazard';

  if (!isSummon) {
    const id = allocateSpawnId(session.world, defId);
    const actor = createActor({ id, def, pos });
    addCanonicalMapActor(session.main.world, session.main.map, actor);
    registerMapTarget(session, actor);
    return { ok: true, id };
  }

  const boss = [...session.world.actors.values()].find((actor) =>
    (actor.kind === 'boss' || actor.kind === 'elite') && isAlive(actor));
  const enemy = [...session.world.actors.values()].find((actor) =>
    actor.team === 'enemy' && actor.kind === 'enemy' && isAlive(actor));
  const owner = boss ?? enemy ?? (isAlive(session.player) ? session.player : undefined);
  if (!owner) return { ok: false, reason: 'no living debug summon owner' };
  const ids = spawnSummons(
    session.world,
    session.defs,
    session.pipe,
    session.player.pos,
    owner.id,
    [{ defId, count: 1, offsets: [{ x: pos.x - session.player.pos.x, y: pos.y - session.player.pos.y }] }],
  );
  if (ids.length === 0) return { ok: false, reason: `could not summon '${defId}'` };
  ensureCanonicalMapActors(session.main.world, session.main.map);
  for (const id of ids) {
    const actor = session.world.actors.get(id);
    if (actor) registerMapTarget(session, actor);
  }
  return { ok: true, id: ids[0] };
}
