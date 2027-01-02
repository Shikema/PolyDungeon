# PolyDungeon — instructions for coding agents

## 0. Read before editing

At the start of every new task, before the first file edit:

1. Check `git status --short --branch` and preserve unrelated user work.
2. Read this file, `PolyDungeon_STATUS.md`, and every file relevant to the requested
   task. Read the approved design sources before touching hero content.
3. If the project or a design decision is unfamiliar, do not make speculative changes.
   Ask the user first, using this wording:

   > Я впервые тут. Пока ничего не меняю. Могу сначала полностью ознакомиться с проектом?

   Wait for confirmation when the task does not explicitly authorize an implementation.
   A direct user request still requires reading the relevant files and stating a short
   plan before editing; the onboarding question is not permission to ignore that request.

## 1. Source-of-truth rules

- Explicit user decisions have highest priority. Never replace a user-recorded design
  with an agent-authored alternative.
- `game/content/hero-kits.ts` is the machine-readable authority for the approved subclass
  roster and its authored fields.
- `PolyDungeon_CLASS_SKILLSETS_APPROVED.md` is the human-readable approval record for
  those same 64 subclass abilities.
- `PolyDungeon_STATUS.md` is the current runtime-status and priority source. Design
  approval does not mean that a mechanic is live or balanced.
- `PolyDungeon_CLASS_SKILLSETS_DRAFT.md` is the iterative user-design companion and
  retains corrections/details that must not be discarded. `PolyDungeon_CLASS_ABILITY_DESIGN.md`
  is historical material with conflicting proposals. Where either contains different IDs,
  names or mechanics, do not copy them into current content; the approved roster wins.
  A detail found only in the draft must be reconciled with the user before deletion or replacement.
- Runtime code and tests describe what is actually implemented. Enemy-side adaptations
  never authorize additional player-side mechanics.

## 2. Approved subclass roster — freeze

On 2026-12-30 the user explicitly approved all **64 current subclass ability bindings**:
16 kits × (1 passive + 2 short automatic abilities + 1 ultimate). Implementation is
required; this is not a request to redesign the roster.

- Do not rename, delete, replace, reorder or silently redesign the approved IDs, names,
  slots, mechanics, triggers, targeting, priorities or details in `hero-kits.ts`.
- Do not use an older design document to restore rejected abilities or replace current
  IDs. In particular, the approved Four Elements kit uses the current rotation binding,
  not the historical void-pull/ice-rain/lava-puddle/chain-lightning table.
- The `combat` flag may change only when the corresponding approved mechanic is actually
  wired into the runtime. Changing that flag is not approval to change the design.
- Numeric damage, cooldown and balance values remain provisional unless the user
  separately approves them. Implementation must preserve explicit bounds and rejected
  mechanics recorded in the roster.
- If a change to approved authored design seems necessary, stop and show the user the
  exact old/new diff. Ask for confirmation before editing; never make the change first
  and ask afterwards.

## 3. Base classes are a separate task

The four existing automatic basic attacks are separate live definitions and are not
proof that a base class is complete. The current design task is to prepare the full
base-class kits with the same **1 passive + 2 short abilities + 1 ultimate** structure,
separately from the 64 subclass abilities. Those base-class kits are not approved by the
subclass freeze and must not be invented or implemented without user review.

## 4. Safe change process

- Work on one bounded increment at a time; do not mix unrelated redesigns or refactors.
- Preserve existing files and user records. Do not restore speculative patches or delete
  historical/user-authored material to resolve a conflict.
- Do not switch/rename branches, merge, or close a pull request without explicit direction
  for the current session.
- Before committing, inspect the diff and run the relevant tests, typecheck and build.
  Update `PolyDungeon_STATUS.md` in the same increment when runtime status or priorities
  change.
- If sources conflict or the requested work is unclear, pause and ask rather than
  guessing.
