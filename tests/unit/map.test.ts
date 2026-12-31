// tests/unit/map.test.ts
// Executable specification for the independent 2.5D map core. These tests do not
// activate the legacy scene runtime or turn the legacy visual boss pits into hazards.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  mapLiquidEffect,
  validateMapDefinition,
  type MapDefinition,
  type MapLiquidDef,
  type MapPhysicsDef,
  type MapSegmentDef,
} from '../../engine/core/map.js';
import {
  addMapActor,
  collapseMapSegment,
  createMap,
  damageMapDebris,
  deserializeMap,
  moveMapActor,
  requestMapDodge,
  serializeMap,
  setMapSegmentElevation,
  spawnMapDebris,
  tickMap,
  type MapRuntime,
} from '../../engine/sim/map.js';

const STEP = 1000 / 60;

function rect(minX: number, minY: number, maxX: number, maxY: number) {
  return { minX, minY, maxX, maxY };
}

function physics(overrides: Partial<MapPhysicsDef> = {}): MapPhysicsDef {
  return {
    gravity: 20,
    dodgeDistance: 1.25,
    dodgeDurationMs: 200,
    dodgeArcHeight: 0.8,
    coyoteTimeMs: 120,
    dodgeCooldownMs: 1000,
    ...overrides,
  };
}

function definition(segments: MapSegmentDef[], overrides: Partial<MapPhysicsDef> = {}): MapDefinition {
  return {
    id: 'map_test',
    bounds: rect(-10, -10, 10, 10),
    cellSize: 1,
    physics: physics(overrides),
    segments,
  };
}

function crossing(liquid?: MapLiquidDef): MapDefinition {
  return definition([
    { id: 'left', rect: rect(-3, -1, -1, 1), elevation: 0 },
    {
      id: 'pit', rect: rect(-1, -1, 0, 1), elevation: 0, kind: 'pit', pitDepth: 2,
      ...(liquid ? { liquid } : {}),
    },
    { id: 'right', rect: rect(0, -1, 3, 1), elevation: 0 },
  ]);
}

function singleFloor(): MapDefinition {
  return definition([{ id: 'floor', rect: rect(-4, -2, 4, 2), elevation: 0 }]);
}

function run(runtime: MapRuntime, steps: number, dtMs = STEP) {
  const events = [];
  for (let i = 0; i < steps; i += 1) events.push(...tickMap(runtime, dtMs));
  return events;
}

function addBody(
  runtime: MapRuntime,
  id: string,
  kind: 'player' | 'enemy' | 'elite' | 'boss' | 'minion' | 'hazard',
  x: number,
  y = 0,
  buffed = false,
) {
  return addMapActor(runtime, { id, kind, pos: { x, y }, radius: 0.2, height: 1, buffed });
}

const water: MapLiquidDef = { kind: 'water', depth: 1, damage: 7, damageType: 'magical' };
const lava: MapLiquidDef = { kind: 'lava', depth: 1 };

test('map core: validates one-cell dodge geometry and liquid rules', () => {
  assert.deepEqual(validateMapDefinition(crossing()), []);
  assert.equal(mapLiquidEffect({ kind: 'water' }), 'damage_respawn');
  assert.equal(mapLiquidEffect({ kind: 'lava' }), 'death');
  assert.equal(mapLiquidEffect({ kind: 'acid' }), 'death');
  assert.equal(mapLiquidEffect({ kind: 'mercury' }), 'death');

  const tooShort = crossing(undefined);
  tooShort.physics.dodgeDistance = tooShort.cellSize;
  assert.ok(validateMapDefinition(tooShort).some((error) => error.includes('greater than cellSize')));

  const badWater = crossing({ kind: 'water', depth: 1 });
  assert.ok(validateMapDefinition(badWater).some((error) => error.includes('damageType')));
  const badLethal = crossing({ kind: 'lava', depth: 1, damage: 4, damageType: 'magical' });
  assert.ok(validateMapDefinition(badLethal).some((error) => error.includes('lethal')));
});

test('map core: independently moving floor carries a grounded body in Z', () => {
  const runtime = createMap(singleFloor());
  const actor = addBody(runtime, 'hero', 'player', 0);
  const started = setMapSegmentElevation(runtime, 'floor', 2, 100);
  assert.equal(started[0].kind, 'segmentMoveStarted');
  run(runtime, 3);
  assert.ok(Math.abs(runtime.segments.get('floor')!.elevation - 1) < 1e-6);
  assert.ok(Math.abs(actor.pos.z - 1) < 1e-6);
  assert.equal(actor.grounded, true);
  run(runtime, 3);
  assert.equal(runtime.segments.get('floor')!.elevation, 2);
  assert.equal(actor.pos.z, 2);
  assert.equal(actor.grounded, true);
});

test('map core: collapse creates a real pit and water respawns at another safe floor', () => {
  const runtime = createMap(definition([
    { id: 'left', rect: rect(-3, -1, -1, 1), elevation: 0 },
    { id: 'collapse', rect: rect(-1, -1, 0, 1), elevation: 0 },
    { id: 'right', rect: rect(0, -1, 3, 1), elevation: 0 },
  ]));
  const actor = addBody(runtime, 'hero', 'player', -0.5);
  const events = collapseMapSegment(runtime, 'collapse', { pitDepth: 2, liquid: water });
  assert.equal(events[0].kind, 'segmentCollapsed');
  assert.equal(runtime.segments.get('collapse')!.kind, 'pit');
  assert.equal(actor.grounded, false);

  const impacts = run(runtime, 45);
  assert.ok(impacts.some((event) => event.kind === 'actorLiquid'
    && event.actorId === 'hero' && event.effect === 'damage_respawn'));
  assert.ok(impacts.some((event) => event.kind === 'actorRespawned' && event.actorId === 'hero'));
  assert.equal(actor.alive, true);
  assert.equal(actor.grounded, true);
  assert.ok(actor.pos.x <= -1 || actor.pos.x >= 0, 'collapsed last-safe cell is not used as a respawn point');
});

test('map core: ceiling debris blocks passage until destroyed', () => {
  const runtime = createMap(singleFloor());
  const actor = addBody(runtime, 'hero', 'player', -1);
  const { debris } = spawnMapDebris(runtime, 'floor', {
    pos: { x: 0, y: 0 }, z: 3, hp: 5, radius: 0.5, height: 1,
  });
  run(runtime, 45);
  assert.equal(debris.phase, 'blocking');
  assert.equal(debris.z, 0);
  const before = { ...actor.pos };
  moveMapActor(runtime, 'hero', { x: 0, y: 0 });
  assert.deepEqual({ x: actor.pos.x, y: actor.pos.y }, { x: before.x, y: before.y });

  const destroyed = damageMapDebris(runtime, debris.id, 5);
  assert.ok(destroyed.some((event) => event.kind === 'debrisDestroyed'));
  assert.equal(debris.phase, 'destroyed');
  assert.equal(moveMapActor(runtime, 'hero', { x: 0, y: 0 }), true);
  assert.equal(actor.pos.x, 0);
});

test('map core: dodge distance crosses one pit cell and lands on the far floor', () => {
  const runtime = createMap(crossing(water));
  const actor = addBody(runtime, 'hero', 'player', -1.1);
  const result = requestMapDodge(runtime, 'hero', { x: 1, y: 0 });
  assert.equal(result.accepted, true);
  run(runtime, 13);
  assert.equal(actor.alive, true);
  assert.equal(actor.grounded, true);
  assert.ok(actor.pos.x > 0, 'dodge ends on the far side rather than falling into the pit');
  assert.equal(runtime.actors.get('hero')!.dodge, undefined);
});

test('map core: coyote time accepts a recent edge exit and rejects an expired one', () => {
  const runtime = createMap(crossing());
  const actor = addBody(runtime, 'hero', 'player', -1.1);
  moveMapActor(runtime, 'hero', { x: -0.9, y: 0 });
  assert.equal(actor.grounded, false);
  const recent = requestMapDodge(runtime, 'hero', { x: 1, y: 0 });
  assert.equal(recent.accepted, true, 'the existing dodge command can be pressed just after the edge');

  const late = addBody(runtime, 'late', 'player', -1.1);
  late.grounded = false;
  delete late.groundSegmentId;
  late.lastGroundedAtMs = -1000;
  late.coyoteUsed = false;
  const expired = requestMapDodge(runtime, 'late', { x: 1, y: 0 });
  assert.equal(expired.accepted, false);
  assert.equal(expired.reason, 'coyote time expired');
});

test('map core: water emits damage intent and respawns on the last safe floor', () => {
  const runtime = createMap(crossing(water));
  const actor = addBody(runtime, 'hero', 'player', -2);
  const safe = { ...actor.lastSafe! };
  actor.pos = { x: -0.5, y: 0, z: 0 };
  actor.grounded = false;
  delete actor.groundSegmentId;
  actor.lastGroundedAtMs = 0;
  const events = run(runtime, 45);
  const impact = events.find((event) => event.kind === 'actorLiquid' && event.actorId === 'hero');
  assert.ok(impact && impact.kind === 'actorLiquid');
  assert.equal(impact.effect, 'damage_respawn');
  assert.deepEqual(impact.damage, { amount: 7, damageType: 'magical' });
  assert.deepEqual(impact.respawn, safe);
  assert.equal(actor.alive, true);
  assert.equal(actor.grounded, true);
  assert.deepEqual(actor.pos, safe);
});

test('map core: water respawn supports a narrow floor that exactly fits the body', () => {
  const runtime = createMap(definition([
    { id: 'left', rect: rect(-2, -1, -1, 1), elevation: 0 },
    { id: 'pit', rect: rect(-1, -1, 0, 1), elevation: 0, kind: 'pit', pitDepth: 2, liquid: water },
    { id: 'right', rect: rect(0, -1, 1, 1), elevation: 0 },
  ]));
  const actor = addMapActor(runtime, {
    id: 'hero', kind: 'player', pos: { x: -1.5, y: 0 }, radius: 0.5, height: 1,
  });
  actor.pos = { x: -0.5, y: 0, z: 0 };
  actor.grounded = false;
  delete actor.groundSegmentId;
  actor.lastGroundedAtMs = 0;
  const events = run(runtime, 45);
  assert.ok(events.some((event) => event.kind === 'actorRespawned' && event.actorId === 'hero'));
  assert.equal(actor.alive, true);
  assert.equal(actor.grounded, true);
  assert.ok(actor.pos.x <= -1 || actor.pos.x >= 0);
});

test('map core: lava and every non-water liquid are lethal, without respawn', () => {
  const runtime = createMap(crossing(lava));
  const actor = addBody(runtime, 'enemy', 'enemy', -2);
  actor.pos = { x: -0.5, y: 0, z: 0 };
  actor.grounded = false;
  delete actor.groundSegmentId;
  actor.lastGroundedAtMs = 0;
  const events = run(runtime, 45);
  assert.equal(actor.alive, false);
  assert.ok(events.some((event) => event.kind === 'actorLiquid'
    && event.actorId === 'enemy' && event.effect === 'death' && event.liquidKind === 'lava'));
  assert.ok(events.some((event) => event.kind === 'actorDied'
    && event.actorId === 'enemy' && event.cause === 'liquid'));
  assert.equal(events.some((event) => event.kind === 'actorRespawned'), false);
  assert.equal(mapLiquidEffect({ kind: 'acid' }), 'death');
});

test('map core: liquid consequences do not depend on player/enemy team', () => {
  for (const { kind, liquid } of [
    { kind: 'player', liquid: lava },
    { kind: 'enemy', liquid: water },
  ] as const) {
    const runtime = createMap(crossing(liquid));
    const actor = addBody(runtime, kind, kind, -2);
    actor.pos = { x: -0.5, y: 0, z: 0 };
    actor.grounded = false;
    delete actor.groundSegmentId;
    actor.lastGroundedAtMs = 0;
    const events = run(runtime, 45);
    if (liquid.kind === 'water') {
      assert.equal(actor.alive, true);
      assert.equal(actor.grounded, true);
      assert.ok(events.some((event) => event.kind === 'actorLiquid' && event.effect === 'damage_respawn'));
    } else {
      assert.equal(actor.alive, false);
      assert.ok(events.some((event) => event.kind === 'actorDied' && event.cause === 'liquid'));
    }
  }
});

test('map core: dodge push affects only ordinary unbuffed enemies', () => {
  const runtime = createMap(definition([
    { id: 'left', rect: rect(-3, -1, 0, 1), elevation: 0 },
    { id: 'pit', rect: rect(0, -1, 1, 1), elevation: 0, kind: 'pit', pitDepth: 2, liquid: lava },
    { id: 'right', rect: rect(1, -1, 4, 1), elevation: 0 },
  ]));
  // The helper's bounds are already large enough for this layout.
  addBody(runtime, 'hero', 'player', -0.4, -0.5);
  const ordinary = addBody(runtime, 'ordinary', 'enemy', -0.3, 0);
  const elite = addBody(runtime, 'elite', 'elite', -0.3, 0);
  const buffed = addBody(runtime, 'buffed', 'enemy', -0.3, 0, true);
  const boss = addBody(runtime, 'boss', 'boss', -0.3, 0);

  const result = requestMapDodge(runtime, 'hero', { x: 1, y: 0 });
  assert.equal(result.accepted, true);
  assert.deepEqual(result.pushedActorIds, ['ordinary']);
  assert.ok(ordinary.knockback);
  assert.equal(elite.knockback, undefined);
  assert.equal(buffed.knockback, undefined);
  assert.equal(boss.knockback, undefined);

  const events = run(runtime, 90);
  assert.equal(ordinary.alive, false, 'the pushed ordinary enemy falls into the liquid pit');
  assert.ok(events.some((event) => event.kind === 'actorDied'
    && event.actorId === 'ordinary' && event.cause === 'liquid'));
  assert.equal(elite.alive, true);
  assert.equal(buffed.alive, true);
  assert.equal(boss.alive, true);
});

test('map core: mutable terrain and vertical state survive JSON round-trip', () => {
  const runtime = createMap(crossing(water));
  addBody(runtime, 'hero', 'player', -1.1);
  spawnMapDebris(runtime, 'right', { pos: { x: 1, y: 0 }, z: 2, hp: 3, radius: 0.4, height: 1 });
  setMapSegmentElevation(runtime, 'right', 1, 100);
  tickMap(runtime, STEP);
  const snapshot = serializeMap(runtime);
  const restored = deserializeMap(JSON.parse(JSON.stringify(snapshot)));
  assert.deepEqual(serializeMap(restored), snapshot);
  const firstEvents = tickMap(runtime, STEP);
  const restoredEvents = tickMap(restored, STEP);
  assert.deepEqual(restoredEvents, firstEvents);
  assert.deepEqual(serializeMap(restored), serializeMap(runtime));
});
