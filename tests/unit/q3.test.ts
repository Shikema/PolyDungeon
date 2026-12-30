// Q3 — composite boss patterns: multiple danger areas and explicit safe geometry.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  validateBossPatternDef,
  type BossPatternDef,
  type ZoneShape,
} from '../../engine/core/definitions.js';
import { isInDanger, patternBeats, pointInZone, resolveSafeSpawn } from '../../engine/sim/boss.js';
import { createField, stepField, type FieldSession } from '../../game/field.js';
import { fieldView } from '../../game/field-view.js';
import { BOSS_COURT } from '../../game/content/field.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];
const origin = { x: 0, y: 0 };

/** A lane + ring footprint with two overlapping safe rectangles. */
function compositePattern(): BossPatternDef {
  return {
    id: 'q3_composite',
    phases: ['phase_1'],
    telegraphMs: 100,
    activeMs: 100,
    recoveryMs: 1000,
    dangerAreas: [
      { shape: 'aabb', w: 18, h: 3.2, offset: { x: 9, y: 0 } },
      { shape: 'ring', innerRadius: 5.5, outerRadius: 9.5 },
    ],
    safeSegments: [
      { shape: 'aabb', w: 12, h: 4, offset: { x: 7, y: 0 } },
      { shape: 'aabb', w: 6, h: 8, offset: { x: 9, y: 0 } },
    ],
    safeMode: 'intersection',
    abilityId: 'ring_hit',
  };
}

function startPattern(s: FieldSession, pattern: BossPatternDef): void {
  s.defs.bossPatterns.register(pattern);
  s.ctl.forceNextPattern = pattern.id;
  s.ctl.parallelThreats = false;
  s.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  stepField(s, idle);
  assert.equal(s.ctl.attack?.patternId, pattern.id);
}

test('q3: validation accepts composite danger areas and rejects malformed composite data', () => {
  const pattern = compositePattern();
  assert.deepEqual(validateBossPatternDef(pattern), []);
  assert.ok(
    validateBossPatternDef({ ...pattern, dangerAreas: [] }).some((error) => error.includes('dangerAreas')),
    'an explicitly empty composite list is invalid',
  );
  assert.ok(
    validateBossPatternDef({ ...pattern, safeMode: 'sometimes' }).some((error) => error.includes('safeMode')),
    'safe mode is an explicit enum',
  );
  assert.ok(
    validateBossPatternDef({ ...pattern, dangerArea: pattern.dangerAreas![0] }).some((error) => error.includes('exactly one')),
    'legacy and composite fields are not ambiguous',
  );
  assert.ok(
    validateBossPatternDef({
      ...pattern,
      dangerArea: undefined,
      dangerAreas: [{ shape: 'circle', radius: -1 }],
    }).some((error) => error.includes('radius')),
    'every composite area is validated',
  );

  const staged: BossPatternDef = {
    id: 'q3_staged_composite',
    phases: ['phase_1'],
    recoveryMs: 1000,
    stages: [{
      telegraphMs: 100,
      activeMs: 100,
      dangerAreas: pattern.dangerAreas,
      safeSegments: pattern.safeSegments,
      safeMode: 'intersection',
      abilityId: 'ring_hit',
    }],
  };
  assert.deepEqual(validateBossPatternDef(staged), []);
  const stagedBeat = patternBeats(staged)[0];
  assert.equal(stagedBeat.dangerAreas.length, 2);
  assert.equal(stagedBeat.safeMode, 'intersection');
});

test('q3: danger areas form a union and composite safe segments form an intersection', () => {
  const pattern = compositePattern();
  const beat = patternBeats(pattern)[0];
  assert.equal(beat.dangerAreas.length, 2);
  assert.equal(beat.dangerArea, beat.dangerAreas[0], 'legacy dangerArea remains the first area');
  assert.equal(beat.safeMode, 'intersection');

  // Only the first safe rectangle contains this point: it is not enough on a composite.
  assert.equal(isInDanger({ x: 2, y: 0 }, origin, pattern), true);
  // Only the second safe rectangle contains this point, which is inside the ring.
  assert.equal(isInDanger({ x: 8, y: 3 }, origin, pattern), true);
  // The overlapping pocket is safe even though it is inside both danger areas.
  assert.equal(isInDanger({ x: 8, y: 0 }, origin, pattern), false);
  // Outside every danger area is already safe, regardless of safe segments.
  assert.equal(isInDanger({ x: 20, y: 0 }, origin, pattern), false);

  const union = { ...pattern, safeMode: 'union' as const };
  assert.equal(isInDanger({ x: 2, y: 0 }, origin, union), false, 'union mode preserves any-safe-segment behavior');
});

test('q3: legacy single-area patterns retain union safety and normalized geometry', () => {
  const pattern: BossPatternDef = {
    ...compositePattern(),
    dangerArea: { shape: 'circle', radius: 20 },
    dangerAreas: undefined,
    safeMode: undefined,
  };
  const beat = patternBeats(pattern)[0];
  assert.equal(beat.dangerAreas.length, 1);
  assert.equal(beat.safeMode, 'union');
  assert.equal(isInDanger({ x: 2, y: 0 }, origin, pattern), false, 'one safe segment is enough for legacy patterns');

  const both = { ...pattern, dangerAreas: [{ shape: 'circle' as const, radius: 3 }] };
  assert.equal(patternBeats(both)[0].dangerAreas.length, 1, 'composite list is complete; legacy field is not duplicated');
  assert.equal(patternBeats(both)[0].dangerArea, patternBeats(both)[0].dangerAreas[0]);

  const implicitComposite = compositePattern();
  delete implicitComposite.safeMode;
  assert.equal(patternBeats(implicitComposite)[0].safeMode, 'intersection', 'composite defaults to intersection');
});

test('q3: overlapping composite areas deal only one hit at detonation', () => {
  const s = createField();
  const pattern: BossPatternDef = {
    id: 'q3_overlap',
    phases: ['phase_1'],
    telegraphMs: 100,
    activeMs: 100,
    recoveryMs: 1000,
    dangerAreas: [
      { shape: 'circle', radius: 12 },
      { shape: 'circle', radius: 12 },
    ],
    abilityId: 'ring_hit',
  };
  startPattern(s, pattern);
  s.player.pos = { x: s.boss.pos.x + 1, y: s.boss.pos.y };
  s.player.hp = 100;
  for (let i = 0; i < 10; i++) stepField(s, idle);
  assert.equal(s.player.hp, 100 - 14, 'overlapping danger areas do not multiply damage');
});

test('q3: detonation honors the safe intersection and the danger union', () => {
  const safeSession = createField();
  startPattern(safeSession, compositePattern());
  const safeOrigin = safeSession.ctl.attack!.origin;
  safeSession.player.pos = { x: safeOrigin.x + 8, y: safeOrigin.y };
  safeSession.player.hp = 100;
  for (let i = 0; i < 10; i++) stepField(safeSession, idle);
  assert.equal(safeSession.player.hp, 100, 'the overlapping safe pocket survives detonation');

  const hitSession = createField();
  startPattern(hitSession, compositePattern());
  const hitOrigin = hitSession.ctl.attack!.origin;
  hitSession.player.pos = { x: hitOrigin.x + 2, y: hitOrigin.y };
  hitSession.player.hp = 100;
  for (let i = 0; i < 10; i++) stepField(hitSession, idle);
  assert.equal(hitSession.player.hp, 86, 'one safe rectangle alone does not protect the player');
});

test('q3: view exposes every danger area and safe segment with transformed geometry', () => {
  const s = createField();
  startPattern(s, compositePattern());
  const view = fieldView(s);
  const danger = view.zones.filter((zone) => zone.color === 'danger');
  const safe = view.zones.filter((zone) => zone.color === 'safe');
  assert.equal(danger.length, 4, 'two footprint + two filling zones');
  assert.equal(safe.length, 2, 'both safe requirements are visible to the renderer');
  assert.ok(danger.every((zone) => zone.shape.shape === 'aabb' || zone.shape.shape === 'ring'));
  assert.ok(safe.every((zone) => zone.shape.shape === 'aabb'));
});

test('q3: field content includes a playable lane + ring composite', () => {
  const s = createField();
  const pattern = s.defs.bossPatterns.get('lane_ring');
  const beat = patternBeats(pattern)[0];
  assert.equal(beat.dangerAreas.length, 2);
  assert.equal(beat.safeMode, 'intersection');
  assert.equal(isInDanger({ x: 2, y: 0 }, origin, pattern), true, 'one safe rectangle is not enough');
  assert.equal(isInDanger({ x: 8, y: 0 }, origin, pattern), false, 'the overlapping pocket is safe');
  assert.deepEqual(s.defs.validateReferences(), []);
});

test('q3: perfect dodge recognizes a composite telegraph and its safe intersection', () => {
  const s = createField();
  const pattern = compositePattern();
  pattern.telegraphMs = 1500;
  s.defs.bossPatterns.register(pattern);
  s.ctl.forceNextPattern = pattern.id;
  s.ctl.parallelThreats = false;
  s.player.pos = { x: s.boss.pos.x + 2, y: s.boss.pos.y };
  s.attackCooldownMs = 999;
  stepField(s, idle);
  assert.equal(s.ctl.attack?.patternId, pattern.id);

  let guard = 0;
  while (guard++ < 200) {
    s.player.hp = 100;
    stepField(s, idle);
    const atk = s.ctl.attack;
    if (atk && atk.stage === 'telegraph' && atk.stageElapsedMs >= pattern.telegraphMs! - 150) break;
  }
  assert.equal(s.dodge.wasInDanger, true, 'the second composite geometry is tracked during telegraph');

  // Move into the overlapping safe pocket just before detonation. Both safe
  // rectangles contain this point, so the composite intersection protects it.
  s.player.pos = { x: s.boss.pos.x + 8, y: s.boss.pos.y };
  assert.equal(isInDanger(s.player.pos, s.ctl.attack!.origin, pattern, s.ctl.attack!.aimDeg), false);
  s.attackCooldownMs = 999;
  stepField(s, idle);
  const adrenaline = (s.player.components.statuses ?? []).find((status) => status.statusId === 'adrenaline');
  assert.ok(adrenaline, 'entering the composite safe intersection in the perfect window grants adrenaline');
});

test('q3: safeSpawn uses the composite danger union rather than only its first area', () => {
  const s = createField();
  const pattern = compositePattern();
  pattern.safeSpawn = { radius: 1, minDist: 2, maxDist: 5, bounds: { w: 30, h: 30 } };
  const beat = patternBeats(pattern)[0];
  const playerPos = { x: 8, y: 0 };
  s.player.pos = playerPos;
  const spawned = resolveSafeSpawn(s.world, origin, beat);
  assert.ok(spawned && spawned.length === 1, 'a composite safe circle can be placed');
  const circle = spawned[0] as ZoneShape & { offset: { x: number; y: number } };
  const center = { x: origin.x + circle.offset.x, y: origin.y + circle.offset.y };
  assert.ok(
    beat.dangerAreas.some((area) => pointInZone(center, origin, area)),
    'spawn center belongs to at least one danger area',
  );
  const distance = Math.hypot(center.x - playerPos.x, center.y - playerPos.y);
  assert.ok(distance >= 2 - 1e-9 && distance <= 5 + 1e-9, 'spawn remains near the player');
});
