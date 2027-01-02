// Provisional base-kit playtest values. These are runtime balance inputs, not a
// final numeric-balance approval and not part of the frozen subclass roster.

export const HERO_BASE_KIT_BALANCE = {
  warrior: { motionCooldownRefundPerSecond: 0.10, reachRangeBonus: 0.8, ironFrontCooldownMultiplier: 0.85, ironFrontBonusDamage: 30, ironFrontArcDeg: 180 },
  rogue: { comboCap: 4, flurryCooldownMultiplier: 0.80, flurryExtraHit: 1 },
  mage: { chargeCap: 3, chargedBonusDamage: 8, chargeCooldownRefundMs: 250, reserveCooldownMultiplier: 0.80, reserveDurationMs: 1600, timelockPauseMs: 1200 },
  demonologist: { dreadCooldownRefundPerSecond: 0.10, fearDurationMs: 1200, chaosRange: 2.4, chaosArcDeg: 120, chaosCooldownMultiplier: 0.85 },
} as const;
