// engine/core/config.ts
//
// ⚠️ INACTIVE_PROPOSAL — these are OLD v4 *inactive proposal* values quoted from the
// PolyDungeon rewrite brief (§5: pure damage / execution). They are NOT live balance
// and must NOT be treated as approved game numbers. The brief explicitly states these
// are "inactive proposal values, not live balance."
//
// They are embedded here ONLY as clearly-marked, inert defaults so the data shape exists
// for later, separate, approved tuning. Do not read them as current balance.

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
    mobThreshold: 0.2, // NOT approved for live play
    bossTelegraph: 1.0, // seconds
    escapeWindow: 0.5, // seconds
    targetLimit: 1,
    poisonCap: 5,
    curseCap: 5,
  },
} as const;

export type InactiveProposal = typeof INACTIVE_PROPOSAL;

// Guard helper: code that wants to "activate" any of these must do so via an explicit,
// separately-approved call — this keeps the inactive status visible at the call site.
export function readInactiveProposal(): Readonly<InactiveProposal> {
  return INACTIVE_PROPOSAL;
}
