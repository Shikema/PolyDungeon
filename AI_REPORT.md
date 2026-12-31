> **Исторический отчёт.** Актуальную live/engine-матрицу и приоритеты смотри в [`PolyDungeon_STATUS.md`](PolyDungeon_STATUS.md).

# AI report — live session vs unit tests

Date: 2026-12-30

## Short answer

The live game has a **bounded, deterministic Boss AI v2** in the legacy `boss` scene. It chooses from authored boss patterns using distance, line of sight, player disabled state, phase, adds, cooldowns and a bounded decision memory. It is **not Deep AI**, does not coordinate a group, and does not learn/adapt over time.

Ordinary scenes now use a separate deterministic **simple pursuit** increment: enemies, bosses, elites, dummies and skeleton-backed ordinary enemies walk toward the nearest living player using the existing collision/navigation primitives. It does **not** run the boss pattern AI in a regular scene; the manual-range boss entity has no pattern controller. Boss/elite arenas pursue only while their fight is armed and root during dangerous cast stages.

## What genuinely runs in the live session

| Area | Live behavior | Verification boundary |
|---|---|---|
| `boss` scene | `createBossArena()` creates a `FieldSession` with `createBossController`; `stepField()` calls `tickBoss()` while the fight is armed. The controller defaults to the `full` profile. | Browser smoke confirms that entering the court arms the fight and starts a telegraph. Unit integration tests exercise the live field controller over many steps. |
| Situation and scoring | `buildAiSituation()` reads player distance, obstacle-blocked LoS, disabled state, phase, living adds and memory. `choosePattern()` scores authored patterns with range fit, bonuses/penalties, cooldowns, anti-spam, novelty and seeded jitter. | `tests/unit/ai.test.ts` and field/boss integration tests cover these decisions and deterministic replay. |
| Intents and authored chains | The full profile evaluates `engage`, `zone`, `summon`, `exploit`, `hook` and `ultimate`. Current field content includes single-step plans such as `hook → cleave` and `frost_totem → nova`; the controller consumes them through `viaChain`. | The field integration test `a successful hook plans cleave` observes the chain in the real field loop. Not every chain is claimed as manually observed in the browser. |
| Phases and parallel threats | Authored phase eligibility, phase transitions, main/background attack slots and the optional arena echo modifier are wired into the legacy controller. | Covered by boss/field unit tests; browser smoke is a smoke check, not a full phase balance audit. |
| Summons | `tickSummons()` runs minion movement/melee and hazard/deployable pulses through the combat pipeline. Adjutants use perception/navigation; this is separate from `engine/sim/ai.ts`. | Unit tests cover summon behavior; the manual range exposes the existing summon definitions through debug buttons. |
| Ordinary pursuit | `tickEnemyMovement()` moves `enemy`/`boss`/`elite` actors with positive speed toward the nearest living player. Statuses, casts, dodges, locomotion ownership and `speed: 0` remain authoritative; minions keep `tickSummons()`. | `tests/unit/enemy-movement.test.ts` covers pursuit, contact, statuses, casting/rooting, wall navigation, field leash behavior, skeleton placements and JSON continuation. |

## What exists in the engine/tests but is not live content

| Capability | Where it exists | Live status |
|---|---|---|
| `basic` AI profile | `choosePattern(..., { profile: 'basic' })` and unit tests | No current scene setup wires an ordinary enemy controller to `basic`; the live boss controller uses `full`. |
| Recursive `followUp.next` chains | `AiMemory`/`choosePattern` engine support and `ai.test.ts` | Current field content declares single-step `followUp` plans, not recursive `next` chains. Recursive continuation is therefore test/engine capability, not a live authored sequence. |
| Synthetic situations and forced pattern hooks | `ai.test.ts`, boss/field tests | These are deterministic test fixtures/debug hooks, not player-facing adaptive behavior. |

## Debug and presentation controls

- **Boss AI** in the debug menu lists the existing patterns eligible for the current phase. **Force next main** and **Force next background** use the controller's existing debug hooks; **Clear forced patterns** restores normal selection. This is a test control, not a new AI behavior.
- The boss-scene HUD `AI` row shows the live pattern and stage (and intent/chain context when available), rather than only the last decision. The debug panel also keeps a compact live readout.
- **Simulation** offers `0.25×`, `0.5×`, `1×`, `2×`, `4×`, and `8×`. The below-1 settings scale the fixed-step simulation clock; they are not just rendering labels.
- HP is textual (`current / max`) in the HUD and actor nameplates. On narrow screens, chunk/zone and other secondary rows are hidden; detailed diagnostics remain available in debug.

## Explicitly not implemented

- **Deep AI core:** no open-ended tactical search or planning beyond the authored, bounded decision pipeline.
- **Group coordination:** no shared squad strategy or coordinated group decisions. A shared summon flow field is navigation, not group AI.
- **Adaptive AI:** no learning from player behavior or adaptation over a campaign. Recent-cast memory, cooldowns and novelty are bounded deterministic bookkeeping, not adaptive learning.

## Verification

- `npm test`: **317/317 unit tests passed**.
- `npm run typecheck` and `npm run build`: passed.
- Browser smoke: **52/52 checks passed** with the sandbox Chromium library path (`LD_LIBRARY_PATH=/tmp/al2023/lib`).
- Live Chromium probes also observed manual ordinary/skeleton/manual-boss pursuit and boss pursuit → telegraph root → leash spawn restoration.
- Manual in-game checklist: see `MANUAL_TEST_RANGE.md`.
