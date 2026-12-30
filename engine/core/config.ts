// engine/core/config.ts
//
// ⚠️ INACTIVE_PROPOSAL — inert defaults for pure damage / execution.
// They are not used by the combat pipeline and are not live balance values;
// the data shape exists for future tuning.

export const INACTIVE_PROPOSAL = {
  pureDamage: {
    // Prefer bonus-vs-immune behavior rather than map clearing; ordinary immunity stays effective.
    behavior: 'bonus-vs-immune' as const,
    charges: 1, // mandatory quantity limit
    targets: 1, // mandatory target limit
    bonusVsImmune: 1.5, // 1.5x bonus against immune-target matchups (proposal only)
  },
  execution: {
    // Player instant kill limited to explicit, telegraphed boss AoE with escape window.
    mobThreshold: 0.2, // inert default, not used in combat
    bossTelegraph: 1.0, // seconds
    escapeWindow: 0.5, // seconds
    targetLimit: 1,
    poisonCap: 5,
    curseCap: 5,
  },
} as const;

export type InactiveProposal = typeof INACTIVE_PROPOSAL;

// Guard helper: keeps the inactive status visible at any call site that uses these values.
export function readInactiveProposal(): Readonly<InactiveProposal> {
  return INACTIVE_PROPOSAL;
}
