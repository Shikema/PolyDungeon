// game/content/field.ts
// MAIN MAP — a 100 x 100 field that is both the production map and the test bench:
//   - test sites (status fields, dummy range, idea pads),
//   - the BOSS COURT: a walled 26 x 18 courtyard whose doorway is the fight trigger.
// Everything here is DATA. Rules live in engine/; the session wires them together.
//
// Boss flow: walking into the court ARMS the fight (boss wakes, telegraphs start and
// their hints appear); walking out (while the boss lives) RESETS the fight and puts the
// boss back to sleep. No boss text is shown anywhere outside an active fight.

import type { AbilityDef, ActorDef, BossPatternAi, BossPatternDef, StatusDef, SummonSpec, ZoneShape } from '../../engine/core/definitions.js';
import type { ProjectileDef } from '../../engine/core/projectile.js';
import type { Obstacle } from '../../engine/sim/world.js';
import { CURSE_BLESS_STATUSES, Q8_STATUSES } from './statuses.js';
import { SKILL_ABILITIES, SKILL_PROJECTILES } from './skills.js';
import { HERO_BASIC_ABILITY_IDS } from './hero-basic-abilities.js';

// ---------------------------------------------------------------------------
// Arena + player
// ---------------------------------------------------------------------------

/** Giant field: 100 x 100 units — room for the test sites and the boss court. */
export const FIELD_ARENA = { minX: -50, minY: -50, maxX: 50, maxY: 50 };

export const FIELD_PLAYER: ActorDef = {
  id: 'hero',
  kind: 'player',
  team: 'player',
  maxHp: 100,
  radius: 0.5,
  speed: 6,
  abilityIds: ['slash', 'arc_bolt', ...HERO_BASIC_ABILITY_IDS],
};

/** Main square (center of the field) — the player spawns here. */
export const FIELD_PLAYER_START = { x: 0, y: 8 };

/** Auto-attack reach beyond the two radii (1.7 + r_player + r_target). */
export const FIELD_PLAYER_ATTACK_RANGE = 1.7;
/** Opt-in automatic ranged vertical slice; content scenes must explicitly enable it. */
export const FIELD_PLAYER_RANGED_RANGE = 12;
export const FIELD_ARC_BOLT_COOLDOWN_MS = 650;

// ---------------------------------------------------------------------------
// Test sites (zones for gameplay ideas + tests)
// ---------------------------------------------------------------------------

export interface FieldZoneDef {
  id: string;
  label: string;
  /** Center + size of the zone rectangle (world units). */
  rect: { x: number; y: number; w: number; h: number };
  kind: 'status' | 'dummies' | 'ideas';
  /** For kind 'status': the status applied while standing inside. */
  statusId?: string;
  /** For kind 'status': explicitly remove these statuses before applying `statusId`. */
  removesStatusIds?: string[];
  /** For kind 'status': how often the status is (re)applied while inside. */
  applyEveryMs?: number;
}

export const FIELD_ZONES: FieldZoneDef[] = [
  { id: 'main', label: 'Main square', rect: { x: -4, y: 0, w: 18, h: 12 }, kind: 'ideas' },
  { id: 'chill', label: 'Chill field (slow)', rect: { x: -30, y: 28, w: 26, h: 18 }, kind: 'status', statusId: 'chilled', removesStatusIds: ['burning'], applyEveryMs: 700 },
  { id: 'burn', label: 'Burn field (DoT)', rect: { x: -30, y: -28, w: 26, h: 18 }, kind: 'status', statusId: 'burning', removesStatusIds: ['chilled', 'frozen'], applyEveryMs: 700 },
  { id: 'dummies', label: 'Dummies range', rect: { x: 0, y: -30, w: 24, h: 12 }, kind: 'dummies' },
  { id: 'ideasA', label: 'Ideas A', rect: { x: 28, y: 28, w: 24, h: 18 }, kind: 'ideas' },
  { id: 'ideasB', label: 'Ideas B', rect: { x: -28, y: -6, w: 24, h: 18 }, kind: 'ideas' },
];

export function inRect(x: number, y: number, r: { x: number; y: number; w: number; h: number }): boolean {
  return Math.abs(x - r.x) <= r.w / 2 && Math.abs(y - r.y) <= r.h / 2;
}

// ---------------------------------------------------------------------------
// Vision dummies (dummy firing range at y = -30)
// ---------------------------------------------------------------------------

export const FIELD_DUMMY: ActorDef = { id: 'dummy', kind: 'enemy', team: 'enemy', maxHp: 60, radius: 0.6, speed: 1.8 };

// ---------------------------------------------------------------------------
// Summons (step 6.2): minions / hazards / deployables
// ---------------------------------------------------------------------------

/** Melee minion summoned by the boss: walks at the player and claws on a cooldown. */
export const FIELD_ADJUTANT: ActorDef = {
  id: 'adjutant',
  kind: 'minion',
  team: 'enemy',
  maxHp: 75,
  radius: 0.55,
  speed: 3.2,
  summonBehavior: { abilityId: 'adjutant_hit', attackEveryMs: 900, effectRange: 0.35, memoryMs: 6000 },
};

/** Hazard: an acid pool that arms briefly, then pulses damage while you stand in it. */
export const FIELD_ACID_HAZARD: ActorDef = {
  id: 'acid_pool',
  kind: 'hazard',
  team: 'enemy',
  maxHp: 1,
  radius: 0.5,
  speed: 0,
  immuneTo: ['physical', 'magical', 'holy', 'cursed', 'pure'],
  summonBehavior: { armMs: 500, pulseMs: 700, lifespanMs: 5200, abilityId: 'acid_hit', effectRange: 2.4 },
};

/** Deployable: a totem that pulses the chill status on players in range. */
export const FIELD_TOTEM: ActorDef = {
  id: 'frost_totem',
  kind: 'deployable',
  team: 'enemy',
  maxHp: 30,
  radius: 0.6,
  speed: 0,
  summonBehavior: { pulseMs: 900, lifespanMs: 6000, statusId: 'chilled', effectRange: 4.5 },
};

/** All summon actor defs registered into the field definition set. */
/** Hazard: spike trap laid on the charge lane (Q6) — arms, pulses, launches hitters. */
export const FIELD_SPIKE_TRAP: ActorDef = {
  id: 'spike_trap',
  kind: 'hazard',
  team: 'enemy',
  maxHp: 1,
  radius: 0.5,
  speed: 0,
  immuneTo: ['physical', 'magical', 'holy', 'cursed', 'pure'],
  summonBehavior: { armMs: 1000, pulseMs: 600, lifespanMs: 900, abilityId: 'spike_hit', effectRange: 1.6, knockback: { distance: 2.6, durationMs: 240 } },
};

/** Hazard: ordinary lava pool; the phase-3 arena ring opts into fight-lifetime at spawn. */
export const FIELD_LAVA_POOL: ActorDef = {
  id: 'lava_pool',
  kind: 'hazard',
  team: 'enemy',
  maxHp: 1,
  radius: 0.5,
  speed: 0,
  immuneTo: ['physical', 'magical', 'holy', 'cursed', 'pure'],
  summonBehavior: { pulseMs: 800, abilityId: 'lava_hit', effectRange: 2.2 },
};

export const FIELD_SUMMONS: ActorDef[] = [FIELD_ADJUTANT, FIELD_ACID_HAZARD, FIELD_TOTEM, FIELD_SPIKE_TRAP, FIELD_LAVA_POOL];

/** Perfect dodge (Q8): leaving the danger zone this long before detonation earns the buff. */
export const FIELD_PERFECT_DODGE_WINDOW_MS = 150;

/**
 * Shrunken phase-3 arena (Q5): lava pools ring the court OUTSIDE this safe
 * rectangle (centered on the court), so the outer floor burns while the middle
 * stays walkable. Offsets are relative to the boss-court center.
 */
export const FIELD_SHRUNK_ARENA = {
  // Inside the boss trigger (±15.0 × ±11.4 around the court center): standing
  // in the fire keeps the fight armed, standing in the middle is safe.
  safeHalfW: 11.5,
  safeHalfH: 6.5,
};

function lavaRingOffsets(): { x: number; y: number }[] {
  const ox = FIELD_SHRUNK_ARENA.safeHalfW + 1.6;
  const oy = FIELD_SHRUNK_ARENA.safeHalfH + 1.6;
  const pts: { x: number; y: number }[] = [];
  const stepX = (2 * ox) / 8;
  for (let i = 0; i <= 8; i++) {
    const x = -ox + i * stepX;
    pts.push({ x, y: -oy }, { x, y: oy });
  }
  const stepY = (2 * oy) / 4;
  for (let i = 1; i < 4; i++) {
    const y = -oy + i * stepY;
    pts.push({ x: -ox, y }, { x: ox, y });
  }
  return pts;
}

export const FIELD_LAVA_RING_OFFSETS = lavaRingOffsets();

/** Summon spec for one shrunken-arena lava ring (spawned around the boss). */
export const FIELD_LAVA_SPEC: SummonSpec = {
  defId: 'lava_pool',
  count: FIELD_LAVA_RING_OFFSETS.length,
  offsets: FIELD_LAVA_RING_OFFSETS,
  // This ring belongs to one boss fight. Other lava_pool spawns keep finite expiry.
  infiniteLifetime: true,
};

export const FIELD_DUMMY_POSITIONS = [
  { x: -9, y: -30 },
  { x: -5.4, y: -30 },
  { x: -1.8, y: -30 },
  { x: 1.8, y: -30 },
  { x: 5.4, y: -30 },
  { x: 9, y: -30 },
];

// ---------------------------------------------------------------------------
// BOSS COURT — a walled courtyard with ONE door. Stepping inside is the trigger.
// ---------------------------------------------------------------------------

export const BOSS_COURT = {
  // Enlarged 2026-12-31: 26x18 → 31.2×24 (reach ≈ ±14.6 × ±11.0, max distance ≈ 18.2).
  // Center 33.6 keeps the east wall (+0.3 half-wall) inside the field bounds (maxX 50).
  center: { x: 33.6, y: 0 },
  w: 31.2,
  h: 24,
  wall: 0.6,
  /** Door gap in the west wall (y range around the center row). */
  doorHalf: 2,
};

/** Portal arrival point just outside the legacy court's west door. */
export const BOSS_ARENA_SPAWN = { x: BOSS_COURT.center.x - BOSS_COURT.w / 2 - 4, y: BOSS_COURT.center.y };

const WALL = BOSS_COURT.wall;

export function bossCourtObstacles(): Obstacle[] {
  const cx = BOSS_COURT.center.x;
  const cy = BOSS_COURT.center.y;
  const x0 = cx - BOSS_COURT.w / 2;
  const x1 = cx + BOSS_COURT.w / 2;
  const y0 = cy - BOSS_COURT.h / 2;
  const y1 = cy + BOSS_COURT.h / 2;
  // Two cover pillars inside the court: they block movement AND the hook's line of
  // sight (a wall between the caster and the player stops the hook from catching).
  const P = 1.2; // half-size
  const px = cx - 6;
  const py = 7;
  return [
    { id: 'wall_n', minX: x0 - WALL / 2, maxX: x1 + WALL / 2, minY: y0 - WALL / 2, maxY: y0 + WALL / 2 },
    { id: 'wall_s', minX: x0 - WALL / 2, maxX: x1 + WALL / 2, minY: y1 - WALL / 2, maxY: y1 + WALL / 2 },
    { id: 'wall_e', minX: x1 - WALL / 2, maxX: x1 + WALL / 2, minY: y0 - WALL / 2, maxY: y1 + WALL / 2 },
    { id: 'wall_w_top', minX: x0 - WALL / 2, maxX: x0 + WALL / 2, minY: y0 - WALL / 2, maxY: cy - BOSS_COURT.doorHalf },
    { id: 'wall_w_bot', minX: x0 - WALL / 2, maxX: x0 + WALL / 2, minY: cy + BOSS_COURT.doorHalf, maxY: y1 + WALL / 2 },
    { id: 'pillar_n', minX: px - P, maxX: px + P, minY: cy - py - P, maxY: cy - py + P },
    { id: 'pillar_s', minX: px - P, maxX: px + P, minY: cy + py - P, maxY: cy + py + P },
  ];
}

/** Inner walkable rectangle of the court (a point inside it arms the fight). */
export const BOSS_TRIGGER = {
  center: { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y },
  halfW: BOSS_COURT.w / 2 - WALL,
  halfH: BOSS_COURT.h / 2 - WALL,
};

export function isInBossCourt(x: number, y: number): boolean {
  return Math.abs(x - BOSS_TRIGGER.center.x) <= BOSS_TRIGGER.halfW && Math.abs(y - BOSS_TRIGGER.center.y) <= BOSS_TRIGGER.halfH;
}

// ---------------------------------------------------------------------------
// Boss actor + abilities + statuses
// ---------------------------------------------------------------------------

export const FIELD_BOSS: ActorDef = {
  id: 'warden',
  kind: 'boss',
  team: 'enemy',
  // 1600 hp ≈ 22 s of uninterrupted auto-attack — long enough for phase_2 (spins +
  // summons) and phase_3 (enrage) to actually play out (400 hp died in ~5 s).
  maxHp: 1600,
  radius: 1.3,
  speed: 2.2,
  phase: 'phase_1',
};

export const FIELD_BOSS_POS = { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y };

/**
 * Q10 elite test actor. It has no boss phase: the controller supplies only a fixed
 * internal event key. Stats are provisional until the later balance milestone.
 */
export const FIELD_ELITE: ActorDef = {
  id: 'elite_warden',
  kind: 'elite',
  team: 'enemy',
  maxHp: 800,
  radius: 1.1,
  speed: 2.4,
};

export const FIELD_SLASH_DAMAGE = 25;
export const FIELD_SLASH_COOLDOWN_MS = 350;

/** One bounded ranged vertical slice: non-piercing, wall-colliding arc bolt. */
export const FIELD_ARC_BOLT: ProjectileDef = {
  id: 'arc_bolt',
  speed: 18,
  radius: 0.18,
  lifetimeMs: 800,
  range: FIELD_PLAYER_RANGED_RANGE,
  pierce: false,
  collideWithObstacles: true,
  viewColor: 0x22d3ee,
};

export const FIELD_PROJECTILES: ProjectileDef[] = [FIELD_ARC_BOLT, ...SKILL_PROJECTILES];

export const FIELD_STATUSES: StatusDef[] = [
  // Slow is PROPORTIONAL to stacks (perStack: 1 → 0.85, 2 → 0.70, 3 → 0.55 …); at 5
  // stacks the carrier FREEZES: the buildup is consumed and 'frozen' (a real stun) is
  // applied through the same statusApply path.
  { id: 'chilled', kind: 'slow', durationMs: 2500, modifiers: { speedMult: 0.85 }, perStack: true, stunAtStacks: 5, freezeStatusId: 'frozen' },
  { id: 'frozen', kind: 'stun', durationMs: 1200, modifiers: { speedMult: 0 } },
  { id: 'burning', kind: 'burn', durationMs: 3000, maxStacks: 5, tick: { everyMs: 1000, amount: 2, damageType: 'magical' } },
  // Perfect dodge (Q8): +30% speed and an instant attack-cooldown refund.
  { id: 'adrenaline', kind: 'buff', durationMs: 2000, modifiers: { speedMult: 1.3 } },
  ...CURSE_BLESS_STATUSES,
  ...Q8_STATUSES,
];

const FIELD_BASE_ABILITIES: AbilityDef[] = [
  {
    id: 'slash',
    attackType: 'melee',
    damageType: 'physical',
    baseAmount: FIELD_SLASH_DAMAGE,
    cooldownMs: FIELD_SLASH_COOLDOWN_MS,
    // Preserve the legacy reach: range + caster radius + target radius.
    range: FIELD_PLAYER_ATTACK_RANGE + FIELD_PLAYER.radius,
    targeting: 'nearestEnemy',
    animationId: 'slash',
    autoCast: true,
  },
  {
    id: 'arc_bolt',
    attackType: 'projectile',
    projectileId: 'arc_bolt',
    damageType: 'magical',
    element: 'lightning',
    baseAmount: 12,
    cooldownMs: FIELD_ARC_BOLT_COOLDOWN_MS,
    range: FIELD_PLAYER_RANGED_RANGE,
    targeting: 'nearestEnemy',
    requireLineOfSight: true,
    animationId: 'arc_bolt_cast',
    autoCast: true,
  },
  { id: 'slam_hit', damageType: 'physical', baseAmount: 12 },
  { id: 'slam_mid_hit', damageType: 'physical', baseAmount: 16 },
  { id: 'slam_far_hit', damageType: 'physical', baseAmount: 20 },
  { id: 'cleave_hit', damageType: 'physical', baseAmount: 15 },
  { id: 'charge_hit', damageType: 'physical', baseAmount: 18 },
  { id: 'ring_hit', damageType: 'physical', baseAmount: 14 },
  { id: 'bolt_hit', damageType: 'magical', baseAmount: 10, element: 'lightning', requireLineOfSight: true },
  { id: 'cross_hit', damageType: 'physical', baseAmount: 14 },
  // Hook: light hit on the catch line; the point of the cast is the drag.
  { id: 'hook_hit', damageType: 'physical', baseAmount: 6, requireLineOfSight: true },
  // Summons (step 6.2)
  { id: 'adjutant_hit', damageType: 'physical', baseAmount: 6 },
  { id: 'acid_hit', damageType: 'magical', baseAmount: 5, element: 'fire' },
  // Charge-lane spikes (Q6) + shrunken-arena lava (Q5)
  { id: 'spike_hit', damageType: 'physical', baseAmount: 8 },
  { id: 'lava_hit', damageType: 'magical', baseAmount: 5, element: 'fire' },
  // Persistent spinning zones: damage ticks while you stand inside.
  { id: 'spin_tick', damageType: 'physical', baseAmount: 6 },
  // Referenced by the execution nova for attribution only; execute path ignores its amount.
  { id: 'annihilation', damageType: 'pure', baseAmount: 0 },
];

export const FIELD_ABILITIES: AbilityDef[] = [...FIELD_BASE_ABILITIES, ...SKILL_ABILITIES];

// ---------------------------------------------------------------------------
// Boss patterns — MMO-style telegraph shapes.
// Shapes face +x before rotation. aimAtPlayer rotates the WHOLE attack around the
// boss at telegraph start (cone/lane weapons track the player).
// ---------------------------------------------------------------------------

const ENRAGE_RADIUS = 17.5; // ~97% of the enlarged reachable court area

export const FIELD_PATTERNS: BossPatternDef[] = [
  {
    id: 'slam',
    phases: ['phase_1', 'phase_2', 'phase_3'],
    ai: { weight: 1.15, range: { min: 0, max: 10 }, closeBonus: 0.3, closeAt: 6, cooldownMs: 6000, intents: { engage: 0.5, exploit: 0.4 } },
    recoveryMs: 1600, // punish window (opens once, after the last wave)
    // THREE-WAVE SLAM — the "position dance": every wave paints BOTH colours around the
    // boss at the same time (red = deadly, green = safe), and the colours SWAP between
    // waves so the player is thrown out, then pulled back in, then has a choice:
    //   wave 1: red is the inner circle  → STEP OUT past it
    //   wave 2: red is the outer ring    → COME CLOSE
    //   wave 3: red is the middle band   → hug the boss OR run far
    // Danger and safety are pattern-specific geometry — nothing is permanently safe.
    stages: [
      {
        telegraphMs: 1100,
        activeMs: 140,
        dangerArea: { shape: 'circle', radius: 4.2 },
        safeSegments: [{ shape: 'ring', innerRadius: 4.2, outerRadius: 19.0 }],
        abilityId: 'slam_hit',
        hint: 'SLAM — red is CLOSE: step out!',
      },
      {
        telegraphMs: 1200,
        activeMs: 140,
        dangerArea: { shape: 'ring', innerRadius: 8.5, outerRadius: 19.0 },
        safeSegments: [{ shape: 'circle', radius: 8.5 }],
        abilityId: 'slam_mid_hit',
        hint: 'SLAM — red is FAR: come close!',
      },
      {
        telegraphMs: 1300,
        activeMs: 140,
        dangerArea: { shape: 'ring', innerRadius: 4.2, outerRadius: 8.5 },
        safeSegments: [{ shape: 'circle', radius: 4.2 }, { shape: 'ring', innerRadius: 8.5, outerRadius: 19.0 }],
        abilityId: 'slam_far_hit',
        hint: 'SLAM — red band: hug the boss or run far!',
      },
    ],
  },
  {
    id: 'cleave',
    phases: ['phase_1', 'phase_2', 'phase_3'],
    ai: { weight: 1.1, range: { min: 0, max: 6.5 }, closeBonus: 0.5, closeAt: 5, cooldownMs: 4000, intents: { engage: 0.9, exploit: 1.0 } },
    telegraphMs: 1300,
    activeMs: 150,
    recoveryMs: 1400,
    // Frontal 90° cone aimed at the player (radius 6.5).
    dangerArea: { shape: 'cone', radius: 6.5, angleDeg: 90 },
    aimAtPlayer: true,
    abilityId: 'cleave_hit',
    hint: 'CLEAVE — get behind the boss!',
  },
  {
    id: 'charge',
    phases: ['phase_1', 'phase_2', 'phase_3'],
    ai: { weight: 1.0, range: { min: 5, max: 14 }, farBonus: 0.6, farAt: 8, cooldownMs: 5000, intents: { zone: 0.8 } },
    telegraphMs: 1400,
    activeMs: 150,
    recoveryMs: 1600,
    // Capsule corridor aimed at the player: 16 long, 2.6 wide. The lane is
    // prepared during the telegraph (Q6): spike traps arm ON the corridor
    // ('forward' placement along the aim) and temporary funnel walls rise
    // along both sides — sidestep early (before the walls close the sides),
    // dash through the lane gaps, or eat spikes + launch + charge hit.
    dangerArea: { shape: 'line', length: 16, width: 2.6 },
    aimAtPlayer: true,
    summon: [
      { defId: 'spike_trap', count: 1, radius: 5.5, jitter: 0.3, placement: 'forward' },
      { defId: 'spike_trap', count: 1, radius: 9, jitter: 0.3, placement: 'forward' },
    ],
    tempWalls: [
      { along: 7, side: 2.1, length: 5, thickness: 0.6, ttlMs: 1900 },
      { along: 7, side: -2.1, length: 5, thickness: 0.6, ttlMs: 1900 },
    ],
    abilityId: 'charge_hit',
    hint: 'CHARGE — sidestep the corridor, mind the spikes!',
  },
  {
    id: 'quake',
    phases: ['phase_1', 'phase_2', 'phase_3'],
    ai: { weight: 1.0, range: { min: 3.5, max: 9 }, cooldownMs: 5000, intents: { engage: 0.3, zone: 0.4 } },
    telegraphMs: 1500,
    activeMs: 150,
    recoveryMs: 1500,
    // Donut around the boss: the inner hole is safe, the outer band hurts.
    dangerArea: { shape: 'ring', innerRadius: 3.2, outerRadius: 7.2 },
    abilityId: 'ring_hit',
    hint: 'QUAKE — stay in the hole or run far!',
  },
  {
    id: 'bolt',
    // BACKGROUND THREAT: lobbed alongside the main cast (e.g. it detonates while a
    // spin or the slam dance resolves) — see BossPatternDef.parallel.
    parallel: true,
    phases: ['phase_1', 'phase_2', 'phase_3'],
    ai: { weight: 1.0, range: { min: 6, max: 16 }, farBonus: 0.5, farAt: 9, cooldownMs: 9000, intents: { zone: 0.8 } },
    telegraphMs: 1600,
    activeMs: 150,
    recoveryMs: 1300,
    // 16 x 3 lane starting at the boss, aimed at the player (offset = local +x).
    dangerArea: { shape: 'aabb', w: 16, h: 3, offset: { x: 8, y: 0 } },
    aimAtPlayer: true,
    abilityId: 'bolt_hit',
    hint: 'BOLT — get off the lane!',
  },
  {
    id: 'hook',
    phases: ['phase_1', 'phase_2', 'phase_3'],
    telegraphMs: 900,
    activeMs: 150,
    recoveryMs: 1300,
    // HOOK: aimed catch-line (24 long, 2 wide — long enough to reach a player
    // camping in a far corner of the court, ~19 units from the boss). The aim TRACKS the player during the
    // telegraph and locks 300 ms before the active window (aimTrackLockMs), so a
    // moving player is read, not instantly caught — sidestep after the lock, or hide
    // behind a pillar. Anyone on the locked line (within maxRange of the caster,
    // WITH a line of sight) is dragged to the boss and stopped stopDistance away.
    // The follow-up plan: a successful catch is answered by CLEAVE (see ai.followUp).
    dangerArea: { shape: 'line', length: 24, width: 2 },
    aimAtPlayer: true,
    aimTrackLockMs: 300,
    pull: { maxRange: 24, requireLineOfSight: true, pullMs: 650, stopDistance: 3.4 },
    abilityId: 'hook_hit',
    ai: {
      weight: 1.05,
      range: { min: 4, max: 26 },
      farBonus: 0.8,
      farAt: 16,
      cooldownMs: 5000,
      intents: { hook: 1.4, zone: 0.35 },
      // Live recursive plan: a successful hook answers with CLEAVE. If the player
      // was disabled while that answer resolves, QUAKE is armed as the next step.
      // The condition keeps the ordinary hook → cleave behavior unchanged when the
      // player is mobile, while making `followUp.next` reachable in the real fight.
      followUp: {
        patternId: 'cleave',
        onlyIfPulled: true,
        next: { patternId: 'quake', onlyIfFrozen: true, ttlMs: 4000 },
      },
    },
    hint: 'HOOK — dodge the line or hide behind a pillar!',
  },
  {
    id: 'cross',
    phases: ['phase_1', 'phase_2', 'phase_3'],
    ai: { weight: 1.05, farBonus: 0.2, farAt: 12, cooldownMs: 7000, intents: { zone: 0.3, engage: 0.2 } },
    recoveryMs: 1500,
    // CROSSFIRE: a `+` lane set that flips to `X` every beat — the safe quadrant swaps
    // between the axes and the diagonals, so the player must re-read the floor each wave.
    // The shape is plain data (ZoneShape 'cross' + rotationDeg): the SAME pattern can be
    // handed to any elite mob controller later — nothing here is boss-specific.
    stages: [
      { telegraphMs: 700, activeMs: 130, dangerArea: { shape: 'cross', length: 32, width: 2.6 }, abilityId: 'cross_hit', hint: 'CROSS + — dodge to a diagonal corner!' },
      { telegraphMs: 700, activeMs: 130, dangerArea: { shape: 'cross', length: 32, width: 2.6, rotationDeg: 45 }, abilityId: 'cross_hit', hint: 'CROSS X — dodge along the axes!' },
      { telegraphMs: 700, activeMs: 130, dangerArea: { shape: 'cross', length: 32, width: 2.6 }, abilityId: 'cross_hit', hint: 'CROSS + — dodge to a diagonal corner!' },
      { telegraphMs: 700, activeMs: 130, dangerArea: { shape: 'cross', length: 32, width: 2.6, rotationDeg: 45 }, abilityId: 'cross_hit', hint: 'CROSS X — dodge along the axes!' },
    ],
  },
  {
    id: 'lane_ring',
    phases: ['phase_2', 'phase_3'],
    ai: { weight: 0.9, range: { min: 5, max: 15 }, cooldownMs: 8000, intents: { zone: 0.65 } },
    telegraphMs: 1500,
    activeMs: 160,
    recoveryMs: 1400,
    // Q3: the danger footprint is the UNION of an aimed lane and a ring. The two
    // green requirements must BOTH contain the player (their intersection is the
    // only safe pocket inside the attack); legacy beats keep union-safe behavior.
    dangerAreas: [
      { shape: 'line', length: 18, width: 3.2 },
      { shape: 'ring', innerRadius: 5.5, outerRadius: 9.5 },
    ],
    safeSegments: [
      { shape: 'aabb', w: 12, h: 4, offset: { x: 7, y: 0 } },
      { shape: 'aabb', w: 6, h: 8, offset: { x: 9, y: 0 } },
    ],
    safeMode: 'intersection',
    aimAtPlayer: true,
    abilityId: 'cross_hit',
    hint: 'LANE + RING — only the overlapping green pocket is safe!',
  },
  {
    id: 'spin_bar_cw',
    phases: ['phase_2', 'phase_3'],
    ai: { weight: 1.0, cooldownMs: 7000, intents: { zone: 0.45 } },
    telegraphMs: 1200, // charge: the strip stands still and fills up
    activeMs: 3200, // median of randomActiveMs; then it spins and burns everyone inside
    randomActiveMs: { min: 2400, max: 4000 },
    recoveryMs: 900,
    damageTickMs: 400,
    spinDuring: 'active',
    dangerArea: { shape: 'bar', length: 32, width: 2.6, spinDegPerSec: 40 },
    abilityId: 'spin_tick',
    hint: 'SPIN BAR (CW) — it charges, then sweeps!',
  },
  {
    id: 'spin_bar_ccw',
    phases: ['phase_2', 'phase_3'],
    ai: { weight: 1.0, cooldownMs: 7000, intents: { zone: 0.45 } },
    telegraphMs: 1200,
    activeMs: 3200,
    randomActiveMs: { min: 2400, max: 4000 },
    recoveryMs: 900,
    damageTickMs: 400,
    spinDuring: 'active',
    dangerArea: { shape: 'bar', length: 32, width: 2.6, spinDegPerSec: -40 },
    abilityId: 'spin_tick',
    hint: 'SPIN BAR (CCW) — it charges, then sweeps!',
  },
  {
    id: 'spin_cross_cw',
    phases: ['phase_2', 'phase_3'],
    ai: { weight: 1.0, cooldownMs: 8000, intents: { zone: 0.45 } },
    telegraphMs: 1300,
    activeMs: 3600,
    randomActiveMs: { min: 2800, max: 4400 },
    recoveryMs: 900,
    damageTickMs: 400,
    spinDuring: 'active',
    dangerArea: { shape: 'cross', length: 32, width: 2.6, spinDegPerSec: 25 },
    abilityId: 'spin_tick',
    hint: 'SPIN CROSS (CW) — it charges, then sweeps!',
  },
  {
    id: 'spin_cross_ccw',
    phases: ['phase_2', 'phase_3'],
    ai: { weight: 1.0, cooldownMs: 8000, intents: { zone: 0.45 } },
    telegraphMs: 1300,
    activeMs: 3600,
    randomActiveMs: { min: 2800, max: 4400 },
    recoveryMs: 900,
    damageTickMs: 400,
    spinDuring: 'active',
    dangerArea: { shape: 'cross', length: 32, width: 2.6, spinDegPerSec: -25 },
    abilityId: 'spin_tick',
    hint: 'SPIN CROSS (CCW) — it charges, then sweeps!',
  },
  {
    id: 'adjutants',
    phases: ['phase_2', 'phase_3'],
    ai: { weight: 1.0, range: { min: 0, max: 9 }, addsPenalty: -1.2, addsAt: 1, cooldownMs: 9000, intents: { summon: 1.5 } },
    telegraphMs: 1200,
    activeMs: 150,
    recoveryMs: 1200,
    // Two melee minions are summoned around the boss when the cast starts; the AoE
    // below is the summoning circle itself (small, centred on the caster).
    dangerArea: { shape: 'circle', radius: 2.6 },
    summon: [{ defId: 'adjutant', count: 2, radius: 4.5, jitter: 1.2 }],
    abilityId: 'ring_hit',
    hint: 'ADJUTANTS — adds are coming!',
  },
  {
    id: 'acid_trail',
    // BACKGROUND THREAT: the acid pools keep pulsing while the main rotation casts.
    parallel: true,
    phases: ['phase_2', 'phase_3'],
    ai: { weight: 1.0, range: { min: 4, max: 14 }, addsPenalty: -0.5, addsAt: 2, cooldownMs: 6000, intents: { summon: 0.6, zone: 0.5 } },
    telegraphMs: 1300,
    activeMs: 150,
    recoveryMs: 1300,
    // Aimed corridor + two acid pools dropped along it (hazards arm briefly, then tick).
    dangerArea: { shape: 'line', length: 16, width: 2.6 },
    aimAtPlayer: true,
    summon: [
      { defId: 'acid_pool', count: 1, radius: 5.5, jitter: 0.4 },
      { defId: 'acid_pool', count: 1, radius: 8.5, jitter: 0.4 },
    ],
    abilityId: 'charge_hit',
    hint: 'ACID TRAIL — pools will burn the lane!',
  },
  {
    id: 'frost_totem',
    // BACKGROUND THREAT: the totem stacks chill while the main rotation casts; its
    // chain plan (freeze → nova) is read by the next MAIN decision.
    parallel: true,
    phases: ['phase_3'],
    ai: {
      weight: 1.15, range: { min: 0, max: 9 }, addsPenalty: -0.6, addsAt: 1, cooldownMs: 9000,
      intents: { summon: 0.8, exploit: 0.5 },
      // CHAIN: if the chill stacks froze the player, the frozen body is answered by the
      // enrage nova (the 3 s telegraph still lets them thaw and run for the safe circle).
      followUp: { patternId: 'nova', onlyIfFrozen: true, ttlMs: 12000 },
    },
    telegraphMs: 1400,
    activeMs: 150,
    recoveryMs: 1400,
    // AoE pulse + a frost totem in the middle: staying near it stacks chill → freeze.
    dangerArea: { shape: 'ring', innerRadius: 2.2, outerRadius: 6.5 },
    summon: [{ defId: 'frost_totem', count: 1, radius: 3.2, jitter: 0.5, placement: 'ring' }],
    abilityId: 'ring_hit',
    hint: 'FROST TOTEM — break it or keep away!',
  },
  {
    id: 'nova', // enrage: execution nova covering almost the whole court
    phases: ['phase_3'],
    ai: { weight: 1.3, cooldownMs: 22000, intents: { ultimate: 1.4 } },
    telegraphMs: 3000,
    activeMs: 200,
    recoveryMs: 2000,
    dangerArea: { shape: 'circle', radius: ENRAGE_RADIUS },
    // RANDOM safe circle: spawned near the player at beat entry, inside the
    // intersection of the enrage circle around the boss and a small radius around the
    // player (so it always lands "slightly beside" them, never on top of them).
    safeSpawn: { radius: 2.0, minDist: 2.6, maxDist: 4.4, bounds: { w: BOSS_COURT.w - 1.2, h: BOSS_COURT.h - 1.2 } },
    // The caster is UNTOUCHABLE while the enrage is being cast (telegraph + active).
    // The recovery punish window stays open as usual.
    invulnerableWhileCasting: true,
    execution: true,
    abilityId: 'annihilation',
    hint: 'ENRAGE — run to the GREEN circle!',
  },
];

// Tactical metadata is consumed only by the new enemyKit/hybrid situational AI.
// Keeping it beside the authored patterns makes hero casting, dodging, movement
// and low-HP responses explicit instead of hiding them in a second attack system.
const FIELD_PATTERN_TACTICS: Record<string, Partial<BossPatternAi>> = {
  slam: { attackType: 'area', situationalIntents: ['burst', 'punish', 'survive'] },
  cleave: { attackType: 'melee', situationalIntents: ['interrupt', 'punish'] },
  charge: { attackType: 'charge', mobility: 'dash', situationalIntents: ['reposition', 'interrupt', 'punish'] },
  quake: { attackType: 'area', situationalIntents: ['burst', 'survive'] },
  bolt: { attackType: 'projectile', situationalIntents: ['reposition', 'punish'] },
  hook: { attackType: 'hook', mobility: 'pull', situationalIntents: ['reposition', 'interrupt'] },
  cross: { attackType: 'area', situationalIntents: ['burst', 'punish'] },
  lane_ring: { attackType: 'area', situationalIntents: ['burst', 'reposition'] },
  spin_bar_cw: { attackType: 'area', situationalIntents: ['survive', 'reposition'] },
  spin_bar_ccw: { attackType: 'area', situationalIntents: ['survive', 'reposition'] },
  spin_cross_cw: { attackType: 'area', situationalIntents: ['survive', 'reposition'] },
  spin_cross_ccw: { attackType: 'area', situationalIntents: ['survive', 'reposition'] },
  adjutants: { attackType: 'summon', situationalIntents: ['survive', 'reposition'] },
  acid_trail: { attackType: 'zone', situationalIntents: ['reposition', 'survive'] },
  frost_totem: { attackType: 'summon', situationalIntents: ['interrupt', 'punish', 'survive'] },
  nova: { attackType: 'area', situationalIntents: ['burst', 'survive'] },
};
for (const pattern of FIELD_PATTERNS) {
  const tactics = FIELD_PATTERN_TACTICS[pattern.id];
  if (tactics) pattern.ai = { ...pattern.ai, ...tactics };
}

/**
 * Stage progression (explicit transitions, deferred mid-attack):
 *   phase_1 → phase_2 at 60% hp  (rotating zones unlock)
 *   phase_2 → phase_3 at 30% hp  (enrage unlocks, pattern switching speeds up)
 */
export const FIELD_PHASE_TRIGGERS = [
  { hpBelow: 0.6, to: 'phase_2' as const },
  { hpBelow: 0.3, to: 'phase_3' as const },
];

/** Invulnerable phase-shift window (ms) on every phase transition. */
export const FIELD_PHASE_TRANSITION_MS = 1200;

/** Per-phase tempo: the punish window (recovery) shrinks — phase 3 swaps patterns faster. */
export const FIELD_RECOVERY_SCALE: Partial<Record<'phase_1' | 'phase_2' | 'phase_3', number>> = {
  phase_3: 0.6,
};

/**
 * Canonical controller profiles shared by retained arenas and map/room spawns.
 * Keeping these as content data prevents a debug/run actor from silently losing
 * phases, recovery tempo, or background threats when its session is recreated.
 */
export const FIELD_BOSS_CONTROLLER_SETTINGS = {
  phaseTriggers: FIELD_PHASE_TRIGGERS,
  phaseTransitionMs: FIELD_PHASE_TRANSITION_MS,
  recoveryScaleByPhase: FIELD_RECOVERY_SCALE,
  parallelThreats: true,
};

export const FIELD_ELITE_CONTROLLER_SETTINGS = {
  phaseTriggers: [] as typeof FIELD_PHASE_TRIGGERS,
  phaseTransitionMs: 0,
  recoveryScaleByPhase: {},
  parallelThreats: true,
};
