// Creation of the isolated, debug-only 1000-enemy stress room.
// Every spawned body is a canonical MapRuntime actor with the ordinary AI controller.

import { createActor } from '../engine/sim/actor.js';
import { allocateSpawnId } from '../engine/sim/world.js';
import { setAbilityCooldown } from '../engine/sim/abilities.js';
import {
  addCanonicalMapActor,
  createMapSession,
  registerMapTarget,
  teleportMapSession,
  type MapSession,
} from './map-session.js';
import {
  STRESS_DEFAULT_COUNT,
  STRESS_DEFAULT_FIRE_EVERY_MS,
  STRESS_ENEMY_DEF,
  STRESS_MAX_COUNT,
  STRESS_PROJECTILE,
  STRESS_CONTENT,
  makeStressAbility,
  type StressRoomOptions,
} from './content/stress.js';

function spawnPosition(index: number, count: number): { x: number; y: number } {
  const columns = Math.min(40, Math.max(1, count));
  const rows = Math.max(1, Math.ceil(count / columns));
  const spacing = 0.9;
  const column = index % columns;
  const row = Math.floor(index / columns);
  return {
    x: (column - (columns - 1) / 2) * spacing,
    y: (row - (rows - 1) / 2) * spacing,
  };
}

function validateOptions(options: StressRoomOptions): { count: number; fireEveryMs: number } {
  const count = options.count ?? STRESS_DEFAULT_COUNT;
  const fireEveryMs = options.fireEveryMs ?? STRESS_DEFAULT_FIRE_EVERY_MS;
  if (!Number.isInteger(count) || count < 0 || count > STRESS_MAX_COUNT) {
    throw new Error(`stress room count must be an integer from 0 to ${STRESS_MAX_COUNT}`);
  }
  if (!Number.isFinite(fireEveryMs) || fireEveryMs < 0) {
    throw new Error('stress room fireEveryMs must be a finite non-negative number');
  }
  return { count, fireEveryMs };
}

/**
 * Build a fresh session so entering/leaving the benchmark cannot mutate the normal
 * session, its encounter balance, terrain, or saved state. The room is intentionally
 * non-persistent; the browser entry point refuses to save it as a normal v2 session.
 */
export function createStressRoom(options: StressRoomOptions = {}): MapSession {
  const { count, fireEveryMs } = validateOptions(options);
  const session = createMapSession(STRESS_CONTENT, 0x5eed);

  // These definitions belong only to this fresh session's registry.
  session.defs.projectiles.register(STRESS_PROJECTILE);
  session.defs.abilities.register(makeStressAbility(fireEveryMs));
  session.defs.actors.register(STRESS_ENEMY_DEF);

  session.stress = {
    actorIds: [],
    fireEveryMs,
    shotsFired: 0,
    rejectedShots: 0,
    startedAtMs: session.world.timeMs,
  };

  // Keep the benchmark alive long enough to observe load, while still routing all
  // damage through the normal pipeline. Player auto-attacks are disabled so the
  // requested enemy/projectile population is not consumed by the hero.
  session.player.maxHp = 1_000_000;
  session.player.hp = session.player.maxHp;
  session.player.immuneTo = ['physical', 'magical', 'holy', 'cursed', 'pure'];
  session.attackCooldownMs = 1_000_000_000;
  setAbilityCooldown(session.player, 'slash', 1_000_000_000);
  setAbilityCooldown(session.player, 'arc_bolt', 1_000_000_000);
  teleportMapSession(session, STRESS_CONTENT.spawn);
  session.flags.playerDead = false;
  session.main.flags.playerDead = false;

  const def = session.defs.actors.get(STRESS_ENEMY_DEF.id);
  for (let index = 0; index < count; index += 1) {
    const id = allocateSpawnId(session.world, STRESS_ENEMY_DEF.id);
    const actor = createActor({ id, def, pos: spawnPosition(index, count) });
    addCanonicalMapActor(session.main.world, session.main.map, actor);
    registerMapTarget(session, actor);
    session.stress.actorIds.push(actor.id);
  }
  return session;
}
