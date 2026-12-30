// tests/unit/ai.test.ts
// BOSS AI ENGINE tests — the boss DECIDES what to cast from the situation.
//  - scorePattern: range band, far/close bonuses, adds penalty, anti-spam,
//    no immediate repeats, novelty, per-pattern cooldown gate;
//  - choosePattern: deterministic for a fixed situation; respects cooldown with a
//    fallback when everything is gated; single candidate shortcut;
//  - rememberCast: recent window, cooldown timestamps, novelty counters;
//  - integration: the field boss actually reacts to player distance (ranged casts
//    from afar, melee cone up close), stops stacking adds, and still replays
//    deterministically for a fixed seed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_NOVELTY_CAP,
  buildAiSituation,
  choosePattern,
  candidatesForPhase,
  createAiMemory,
  dropPendingFollowUp,
  evaluateIntents,
  rememberCast,
  resolveFollowUp,
  scorePattern,
  type AiMemory,
  type AiSituation,
} from '../../engine/sim/ai.js';
import type { BossPatternAi, BossPatternDef } from '../../engine/core/definitions.js';
import { createField, stepField } from '../../game/field.js';
import { damageEvent } from '../../engine/core/events.js';
import { BOSS_COURT } from '../../game/content/field.js';

const IDLE = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function pat(id: string, ai: BossPatternAi, phases: BossPatternDef['phases'] = ['phase_1', 'phase_2', 'phase_3']): BossPatternDef {
  return {
    id,
    phases,
    telegraphMs: 1000,
    activeMs: 100,
    recoveryMs: 500,
    dangerArea: { shape: 'circle', radius: 1 },
    abilityId: 'ring_hit',
    ai,
  };
}

function sit(over: Partial<AiSituation> = {}): AiSituation {
  return {
    playerDist: 5,
    losBlocked: false,
    playerDisabled: false,
    phase: 'phase_1',
    lastPatternId: null,
    recentPatternIds: [],
    adds: 0,
    timeMs: 10000,
    lastCastAtMs: {},
    castsSince: {},
    pulledLastCast: false,
    frozenSinceLastCast: false,
    pendingFollowUp: null,
    castsTotal: 0,
    jitter: 0.42,
    ...over,
  };
}

test('ai: score — range band prefers the matching distance', () => {
  const melee = pat('melee', { range: { min: 0, max: 6 } });
  const ranged = pat('ranged', { range: { min: 8, max: 16 } });
  const close = sit({ playerDist: 3 });
  const far = sit({ playerDist: 13 });
  assert.ok(scorePattern(melee, close) > scorePattern(ranged, close), 'melee wins up close');
  assert.ok(scorePattern(ranged, far) > scorePattern(melee, far), 'ranged wins at distance');
  // far outside the band the score decays to 0.
  assert.equal(scorePattern(ranged, sit({ playerDist: 40 })), 0);
});

test('ai: score — farBonus pulls a runner in, closeBonus rewards hugging', () => {
  // Same id → same deterministic jitter, so only the bonus differs.
  const base = pat('x', { weight: 1, range: { min: 0, max: 20 } });
  const pull = pat('x', { weight: 1, range: { min: 0, max: 20 }, farBonus: 0.8, farAt: 8 });
  const hug = pat('x', { weight: 1, range: { min: 0, max: 20 }, closeBonus: 0.8, closeAt: 4 });
  const far = sit({ playerDist: 12 });
  const close = sit({ playerDist: 2 });
  assert.ok(scorePattern(pull, far) > scorePattern(base, far));
  assert.equal(scorePattern(pull, close), scorePattern(base, close), 'farBonus does not fire up close');
  assert.ok(scorePattern(hug, close) > scorePattern(base, close));
  assert.equal(scorePattern(hug, far), scorePattern(base, far), 'closeBonus does not fire at range');
});

test('ai: score — adds penalty suppresses summon patterns when the arena is busy', () => {
  const summon = pat('summon', { weight: 1, addsPenalty: -1.2, addsAt: 1 });
  const clean = sit({ adds: 0 });
  const busy = sit({ adds: 1 });
  assert.ok(scorePattern(summon, busy) < scorePattern(summon, clean));
  // A strong penalty can drive the score negative — the pattern is simply not picked.
  assert.ok(scorePattern(summon, sit({ adds: 3 })) < 0);
});

test('ai: score — anti-spam, no immediate repeat, novelty, cooldown gate', () => {
  const p = pat('p', { weight: 1 });
  const fresh = scorePattern(p, sit({ jitter: 0.5 }));
  const recent = scorePattern(p, sit({ recentPatternIds: ['p'], jitter: 0.5 }));
  const repeated = scorePattern(p, sit({ lastPatternId: 'p', jitter: 0.5 }));
  assert.ok(recent < fresh, 'recently used loses a chunk');
  assert.ok(repeated < recent, 'immediate repeat is nearly blocked');
  // Novelty: skipping casts makes the pattern more attractive, capped.
  const skipped = scorePattern(p, sit({ castsSince: { p: 3 }, jitter: 0.5 }));
  const skippedMax = scorePattern(p, sit({ castsSince: { p: AI_NOVELTY_CAP + 10 }, jitter: 0.5 }));
  assert.ok(skipped > fresh);
  assert.equal(skippedMax, scorePattern(p, sit({ castsSince: { p: AI_NOVELTY_CAP }, jitter: 0.5 })), 'novelty is capped');
  // Cooldown gate.
  const cd = pat('ult', { weight: 5, cooldownMs: 20000 });
  assert.equal(scorePattern(cd, sit({ timeMs: 10000, lastCastAtMs: { ult: 5000 } })), 0, 'gated while cooling down');
  assert.ok(scorePattern(cd, sit({ timeMs: 30000, lastCastAtMs: { ult: 5000 } })) > 0, 'available again after the cooldown');
  assert.ok(scorePattern(cd, sit({ timeMs: 10000, lastCastAtMs: { ult: 5000 } }), { ignoreCooldown: true }) > 0);
});

test('ai: choosePattern — deterministic, picks the best, falls back when all are gated', () => {
  const melee = pat('melee', { weight: 1, range: { min: 0, max: 6 } });
  const ranged = pat('ranged', { weight: 1, range: { min: 8, max: 16 } });
  const s = sit({ playerDist: 12 });
  const a = choosePattern([melee, ranged], s);
  const b = choosePattern([melee, ranged], s);
  assert.ok(a && b);
  assert.equal(a.pattern.id, 'ranged');
  assert.equal(a.pattern.id, b.pattern.id, 'same situation → same choice');
  assert.deepEqual(a.ranked.map((r) => r.id), b.ranked.map((r) => r.id));
  assert.ok(a.ranked[0].score >= a.ranked[1].score, 'ranked best first');
  // Single candidate shortcut.
  assert.equal(choosePattern([melee], s)?.pattern.id, 'melee');
  assert.equal(choosePattern([], s), null);
  // Everything on cooldown → the gate is ignored, the boss still casts something.
  const u1 = pat('u1', { weight: 3, cooldownMs: 99999 });
  const u2 = pat('u2', { weight: 2, cooldownMs: 99999 });
  const gated = sit({ timeMs: 1000, lastCastAtMs: { u1: 500, u2: 500 } });
  const dec = choosePattern([u1, u2], gated);
  assert.ok(dec && dec.score > 0, 'fallback ignores the cooldown gate');
  assert.equal(dec?.pattern.id, 'u1', 'fallback still prefers the heavier pattern');
});

test('ai: rememberCast — recent window, cooldown stamps, novelty counters', () => {
  const mem: AiMemory = { recentPatternIds: [], lastPatternId: null, lastCastAtMs: {}, castsSince: {}, pulledLastCast: false, frozenSinceLastCast: false, castsTotal: 0, pendingFollowUp: null };
  rememberCast(mem, 'a', 1000);
  rememberCast(mem, 'b', 2000);
  assert.equal(mem.lastPatternId, 'b');
  assert.deepEqual(mem.recentPatternIds, ['a', 'b']);
  assert.equal(mem.lastCastAtMs.a, 1000);
  assert.equal(mem.castsSince.a, 1, 'a was skipped once since its cast');
  assert.equal(mem.castsSince.b, 0);
  for (const id of ['c', 'd', 'e', 'f']) rememberCast(mem, id, 3000);
  assert.ok(mem.recentPatternIds.length <= 4, 'recent window is bounded');
  assert.equal(mem.recentPatternIds.at(-1), 'f');
});

test('ai: candidatesForPhase — only phase-eligible patterns take part', () => {
  const defs = createField().defs;
  const p1 = candidatesForPhase(defs, 'phase_1').map((p) => p.id).sort();
  const p2 = candidatesForPhase(defs, 'phase_2').map((p) => p.id).sort();
  const p3 = candidatesForPhase(defs, 'phase_3').map((p) => p.id).sort();
  for (const spin of ['spin_bar_cw', 'spin_bar_ccw', 'spin_cross_cw', 'spin_cross_ccw']) {
    assert.ok(!p1.includes(spin), `${spin} is not a phase_1 pattern`);
    assert.ok(p2.includes(spin));
  }
  assert.ok(p3.includes('nova') && p3.includes('frost_totem'));
  assert.ok(!p1.includes('nova') && !p2.includes('nova'));
});

test('ai: buildAiSituation reads the player distance, adds and memory', () => {
  const s = createField();
  s.player.pos = { x: 40, y: 4 };
  const mem: AiMemory = { recentPatternIds: ['x'], lastPatternId: 'x', lastCastAtMs: { x: 123 }, castsSince: { x: 2 }, pulledLastCast: true, frozenSinceLastCast: false, castsTotal: 5, pendingFollowUp: null };
  const boss = s.boss.pos;
  const out = buildAiSituation(s.world, boss, mem, 2, 0.7);
  assert.ok(Math.abs(out.playerDist - Math.hypot(40 - boss.x, 4 - boss.y)) < 1e-9);
  assert.equal(out.adds, 2);
  assert.equal(out.lastPatternId, 'x');
  assert.deepEqual(out.recentPatternIds, ['x']);
  assert.equal(out.lastCastAtMs.x, 123);
  assert.equal(out.castsSince.x, 2);
  assert.equal(out.timeMs, s.world.timeMs);
});

test('ai: field boss reacts to distance — melee cone up close, ranged casts from afar', () => {
  const c = BOSS_COURT.center;

  function picksFor(px: number, py: number): { ctx: Map<string, number>; close: number; far: number } {
    const s = createField();
    // Measure distance-based pattern scoring without locomotion changing the range.
    s.boss.speed = 0;
    s.player.pos = { x: px, y: py };
    stepField(s, IDLE);
    s.pipe.resolveEvent(s.world, damageEvent({ sourceId: 'player', targetId: 'boss', damageType: 'physical', amount: 290 }));
    stepField(s, IDLE);
    const ctx = new Map<string, number>();
    let close = 0;
    let far = 0;
    let lastCursor = -1;
    for (let i = 0; i < 120000; i++) {
      s.player.hp = 100;
      s.boss.hp = 110;
      if (s.ctl.current !== 'phase_3') s.ctl.current = 'phase_3';
      s.player.pos = { x: px, y: py };
      stepField(s, IDLE);
      if (s.ctl.patternCursor !== lastCursor) {
        lastCursor = s.ctl.patternCursor;
        const id = s.ctl.lastPatternId ?? '?';
        ctx.set(id, (ctx.get(id) ?? 0) + 1);
        if (id === 'cleave') close += 1;
        if (id === 'charge' || id === 'bolt') far += 1;
      }
    }
    return { ctx, close, far };
  }

  const near = picksFor(c.x + 2, c.y);
  const away = picksFor(c.x + 14, c.y + 9);
  // Up close the aimed cone is one of the boss's favourite answers.
  assert.ok((near.ctx.get('cleave') ?? 0) > (away.ctx.get('cleave') ?? 0) * 3, 'cleave strongly prefers a close player');
  // From afar the two ranged lane casts dominate the close player case.
  assert.ok(away.far > away.close * 3, 'charge/bolt dominate when the player is far');
  assert.ok(away.far > near.far * 3, 'more ranged picks for a far player');
  // The AI is varied: it does not spam one pattern.
  for (const [id, n] of near.ctx) assert.ok(n < 0.5 * [...near.ctx.values()].reduce((a, b) => a + b, 0), `${id} is not spammed (close)`);
});

test('ai: the boss does not stack adds while adjutants are alive', () => {
  const c = BOSS_COURT.center;
  const s = createField();
  s.player.pos = { x: c.x + 2, y: c.y };
  stepField(s, IDLE);
  s.pipe.resolveEvent(s.world, damageEvent({ sourceId: 'player', targetId: 'boss', damageType: 'physical', amount: 290 }));
  stepField(s, IDLE);
  // Count adjutants CASTS (main-rotation starts), not sampled steps: a cast is
  // "stacking" only when adds were already up BEFORE the deciding step — the cast's
  // own summons appear during its telegraph and must not count against it.
  let castsWithAdds = 0;
  let totalCasts = 0;
  let lastCursor = -1;
  for (let i = 0; i < 90000; i++) {
    s.player.hp = 100;
    s.boss.hp = 110;
    // Keep the player alive and standing still so only the AI behaviour is measured.
    const addsBefore = s.world.summons?.byId.size ?? 0;
    stepField(s, IDLE);
    if (s.ctl.patternCursor !== lastCursor) {
      lastCursor = s.ctl.patternCursor;
      if (s.ctl.lastPatternId === 'adjutants') {
        totalCasts += 1;
        if (addsBefore > 0) castsWithAdds += 1;
      }
    }
  }
  // While adds are up the boss should almost never choose the summon pattern again.
  assert.ok(castsWithAdds <= 1, `adjutants re-cast while adds alive: ${castsWithAdds} of ${totalCasts} casts`);
});

test('ai: determinism — the same seed replays the same decisions', () => {
  function run(): string {
    const s = createField();
    s.player.pos = { x: BOSS_COURT.center.x + 9, y: 3 };
    stepField(s, IDLE);
    s.pipe.resolveEvent(s.world, damageEvent({ sourceId: 'player', targetId: 'boss', damageType: 'physical', amount: 290 }));
    stepField(s, IDLE);
    const seq: string[] = [];
    let lastCursor = -1;
    for (let i = 0; i < 40000; i++) {
      s.player.hp = 100;
      s.boss.hp = 110;
      if (s.ctl.current !== 'phase_3') s.ctl.current = 'phase_3';
      stepField(s, IDLE);
      if (s.ctl.patternCursor !== lastCursor) {
        lastCursor = s.ctl.patternCursor;
        seq.push(s.ctl.lastPatternId ?? '?');
      }
    }
    return seq.join(',');
  }
  const a = run();
  const b = run();
  assert.ok(a.length > 0);
  assert.equal(a, b, 'same seed → identical pattern sequence');
});


// ---------------------------------------------------------------------------
// Decision engine v2: intents, chains, profiles, pull feasibility
// ---------------------------------------------------------------------------

test('ai: evaluateIntents — the situation asks for the right intents', () => {
  const ids = (sit2: Partial<AiSituation>): string[] => evaluateIntents(sit(sit2)).map((i) => i.id);
  // Close player → engage, no zone.
  const close = ids({ playerDist: 3 });
  assert.ok(close.includes('engage') && !close.includes('zone'));
  // Far player → zone + hook (visible, in band), no engage.
  const far = ids({ playerDist: 11 });
  assert.ok(far.includes('zone') && far.includes('hook') && !far.includes('engage'));
  // Just beyond melee reach the hook intent already applies (punish the retreat).
  assert.ok(ids({ playerDist: 4.5 }).includes('hook'));
  // Blocked sight → no hook intent.
  assert.ok(!ids({ playerDist: 11, losBlocked: true }).includes('hook'));
  // Out of hook band → no hook intent.
  assert.ok(!ids({ playerDist: 30 }).includes('hook'));
  // Adds alive → no summon intent; arena empty → summon.
  assert.ok(!ids({ playerDist: 5, adds: 2 }).includes('summon'));
  assert.ok(ids({ playerDist: 5, adds: 0 }).includes('summon'));
  // Frozen player → exploit; phase_3 → ultimate.
  assert.ok(ids({ playerDist: 5, playerDisabled: true }).includes('exploit'));
  assert.ok(ids({ playerDist: 5, phase: 'phase_3' }).includes('ultimate'));
  assert.ok(!ids({ playerDist: 5, phase: 'phase_1' }).includes('ultimate'));
});

test('ai: intent affinity steers the pick; the basic profile ignores intents', () => {
  const zoneA = pat('zoneA', { weight: 1, intents: { zone: 2.0 } });
  const zoneB = pat('zoneB', { weight: 1, intents: { engage: 2.0 } });
  const far = sit({ playerDist: 14 });
  const close = sit({ playerDist: 3 });
  assert.equal(choosePattern([zoneA, zoneB], far, { profile: 'full' })?.pattern.id, 'zoneA');
  assert.equal(choosePattern([zoneA, zoneB], close, { profile: 'full' })?.pattern.id, 'zoneB');
  // Basic profile: intents are ignored → the deterministic base+jitter decides (equal weights).
  const basicFar = choosePattern([zoneA, zoneB], far, { profile: 'basic' });
  const basicClose = choosePattern([zoneA, zoneB], close, { profile: 'basic' });
  assert.equal(basicFar?.pattern.id, basicClose?.pattern.id, 'basic profile does not react to distance via intents');
  // The full-profile decision reports the dominant intent.
  assert.equal(choosePattern([zoneA, zoneB], far, { profile: 'full' })?.intent, 'zone');
});

test('ai: chains — an armed plan fires when its condition holds', () => {
  const hook = pat('hook', { weight: 1, followUp: { patternId: 'answer', onlyIfPulled: true } });
  const answer = pat('answer', { weight: 0.1, range: { min: 0, max: 5 } });
  const other = pat('other', { weight: 5, range: { min: 0, max: 20 } });
  const plan = (from: string, over: Partial<NonNullable<AiSituation['pendingFollowUp']>> = {}): NonNullable<AiSituation['pendingFollowUp']> => ({
    patternId: 'answer',
    fromPatternId: from,
    onlyIfPulled: true,
    onlyIfFrozen: false,
    expiresAtMs: null,
    armedAtCast: 1,
    sawFrozen: false,
    ...over,
  });
  // A successful catch (decision-scoped plan, nothing else cast since): the plan wins
  // even though `other` scores much higher.
  const pulled = sit({
    playerDist: 4, lastPatternId: 'hook', pulledLastCast: true, castsTotal: 1,
    recentPatternIds: ['hook'], pendingFollowUp: plan('hook'),
  });
  const dec = choosePattern([hook, answer, other], pulled, { profile: 'full' });
  assert.equal(dec?.pattern.id, 'answer');
  assert.equal(dec?.viaChain, true);
  // Without the catch the plan is dropped → regular scoring picks `other`.
  const missed = sit({
    playerDist: 4, lastPatternId: 'hook', pulledLastCast: false, castsTotal: 1,
    recentPatternIds: ['hook'], pendingFollowUp: plan('hook'),
  });
  assert.equal(choosePattern([hook, answer, other], missed, { profile: 'full' })?.pattern.id, 'other');
  // A decision-scoped plan is dead once something else was cast.
  const late = sit({
    playerDist: 4, lastPatternId: 'bolt', pulledLastCast: true, castsTotal: 2,
    recentPatternIds: ['hook', 'bolt'], pendingFollowUp: plan('hook'),
  });
  assert.equal(choosePattern([hook, answer, other], late, { profile: 'full' })?.pattern.id, 'other');
  // A TTL plan survives unrelated casts (the condition is still ripe later).
  const ttl = plan('totem', { onlyIfPulled: false, onlyIfFrozen: true, expiresAtMs: 20000 });
  const ripe = sit({
    playerDist: 4, lastPatternId: 'bolt', castsTotal: 3, frozenSinceLastCast: true,
    recentPatternIds: ['totem', 'bolt'], pendingFollowUp: { ...ttl, sawFrozen: false },
  });
  assert.equal(choosePattern([hook, answer, other], ripe, { profile: 'full' })?.pattern.id, 'answer');
  // The plan's OWN frozen sampler counts even when the cast-scoped flag was reset.
  const sawFrozen = sit({
    playerDist: 4, lastPatternId: 'bolt', castsTotal: 3, frozenSinceLastCast: false,
    recentPatternIds: ['totem', 'bolt'], pendingFollowUp: { ...ttl, sawFrozen: true },
  });
  assert.equal(choosePattern([hook, answer, other], sawFrozen, { profile: 'full' })?.pattern.id, 'answer');
  // ...but not past its TTL.
  const stale = sit({
    playerDist: 4, lastPatternId: 'bolt', castsTotal: 3, timeMs: 25000, frozenSinceLastCast: true,
    recentPatternIds: ['totem', 'bolt'], pendingFollowUp: { ...ttl, sawFrozen: false },
  });
  assert.equal(choosePattern([hook, answer, other], stale, { profile: 'full' })?.pattern.id, 'other');
  // The basic profile never chains.
  const basic = choosePattern([hook, answer, other], pulled, { profile: 'basic' });
  assert.notEqual(basic?.viaChain, true);
  // resolveFollowUp is a pure read of the armed plan.
  assert.equal(resolveFollowUp(pulled)?.patternId, 'answer');
  assert.equal(resolveFollowUp(missed), null);
});

test('ai: rememberCast resets the pull flag, counts casts, arms plans, and creates the memory', () => {
  const mem = createAiMemory();
  assert.deepEqual({ ...mem }, { recentPatternIds: [], lastPatternId: null, lastCastAtMs: {}, castsSince: {}, pulledLastCast: false, frozenSinceLastCast: false, castsTotal: 0, pendingFollowUp: null });
  mem.pulledLastCast = true;
  mem.frozenSinceLastCast = true;
  rememberCast(mem, 'hook', 500);
  assert.equal(mem.pulledLastCast, false, 'a new cast has not pulled anyone yet');
  assert.equal(mem.frozenSinceLastCast, false, 'the freeze window restarts with the cast');
  assert.equal(mem.castsTotal, 1);
  assert.equal(mem.lastCastAtMs.hook, 500);
  assert.equal(mem.pendingFollowUp, null, 'no plan when the pattern declares none');
  // A cast WITH a followUp arms the plan (decision-scoped when ttlMs is absent).
  rememberCast(mem, 'hook', 900, { patternId: 'cleave', onlyIfPulled: true });
  assert.deepEqual(mem.pendingFollowUp, {
    patternId: 'cleave', fromPatternId: 'hook', onlyIfPulled: true, onlyIfFrozen: false, expiresAtMs: null, armedAtCast: 2, sawFrozen: false,
  });
  // ttlMs arms a plan that survives unrelated casts.
  rememberCast(mem, 'totem', 1500, { patternId: 'nova', onlyIfFrozen: true, ttlMs: 5000 });
  const armed = (mem as AiMemory).pendingFollowUp;
  assert.equal(armed?.expiresAtMs, 6500);
  dropPendingFollowUp(mem);
  assert.equal((mem as AiMemory).pendingFollowUp, null);
});

test('ai: followUp.next arms only after the current chain step is consumed', () => {
  const mem = createAiMemory();
  const patterns = [pat('start', {}), pat('middle', {}), pat('end', {})];
  rememberCast(mem, 'start', 1000, {
    patternId: 'middle',
    next: { patternId: 'end', onlyIfFrozen: true, ttlMs: 500 },
  });
  assert.equal(mem.pendingFollowUp?.patternId, 'middle');
  assert.equal(mem.pendingFollowUp?.armedAtCast, 1);
  assert.deepEqual(mem.pendingFollowUp?.next, {
    patternId: 'end', onlyIfFrozen: true, ttlMs: 500,
  });

  const first = sit({
    timeMs: 1100,
    lastPatternId: 'start',
    recentPatternIds: ['start'],
    castsTotal: 1,
    pendingFollowUp: mem.pendingFollowUp ? { ...mem.pendingFollowUp } : null,
  });
  assert.equal(choosePattern(patterns, first, { profile: 'full' })?.pattern.id, 'middle');

  // The owner consumes `middle`, then arms its explicit continuation. The next
  // step gets a fresh decision scope/TTL from this cast, not from `start`.
  const continuation = mem.pendingFollowUp?.next;
  dropPendingFollowUp(mem);
  rememberCast(mem, 'middle', 2000, undefined, { chain: continuation });
  assert.equal(mem.pendingFollowUp?.patternId, 'end');
  assert.equal(mem.pendingFollowUp?.fromPatternId, 'middle');
  assert.equal(mem.pendingFollowUp?.armedAtCast, 2);
  assert.equal(mem.pendingFollowUp?.expiresAtMs, 2500);

  const second = sit({
    timeMs: 2100,
    lastPatternId: 'middle',
    recentPatternIds: ['start', 'middle'],
    castsTotal: 2,
    playerDisabled: true,
    pendingFollowUp: mem.pendingFollowUp ? { ...mem.pendingFollowUp } : null,
  });
  assert.equal(choosePattern(patterns, second, { profile: 'full' })?.pattern.id, 'end');
});

test('ai: pull feasibility — a hook is not thrown at a wall or beyond its reach', () => {
  const hook = pat('hook', { weight: 1, intents: { hook: 2 } });
  hook.pull = { maxRange: 16, requireLineOfSight: true, pullMs: 400, stopDistance: 3 };
  const open = scorePattern(hook, sit({ playerDist: 11, losBlocked: false }));
  const blocked = scorePattern(hook, sit({ playerDist: 11, losBlocked: true }));
  const tooFar = scorePattern(hook, sit({ playerDist: 20, losBlocked: false }));
  assert.ok(blocked < open * 0.2, 'blocked line of sight kills the hook score');
  assert.ok(tooFar < open * 0.2, 'out of range kills the hook score');
  // requireLineOfSight: false → the block does not matter.
  const noLos = pat('hook2', { weight: 1 });
  noLos.pull = { maxRange: 16, requireLineOfSight: false, pullMs: 400, stopDistance: 3 };
  const a = scorePattern(noLos, sit({ playerDist: 11, losBlocked: false }));
  const b = scorePattern(noLos, sit({ playerDist: 11, losBlocked: true }));
  assert.equal(a, b, 'a LOS-free pull ignores walls');
});
