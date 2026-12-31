> **Historical report.** The authoritative live/engine matrix and priorities are in
> [`PolyDungeon_STATUS.md`](PolyDungeon_STATUS.md). This report describes an earlier manual-scene
> increment; its scene names, presentation details and test counts are snapshots, not the current contract.

# AI report — live session vs unit tests

Date: 2026-12-30

## Short answer

The game has a bounded, deterministic **Boss AI v2** in the legacy `boss` and `elite`
scenes. It chooses authored patterns using distance, line of sight, player disabled state,
phase, adds, cooldowns and bounded decision memory. It is **not Deep AI**: it does not
coordinate a group or learn/adapt over time.

The former engine-only integration is now connected to the **manual debug range**. Ordinary
map scenes have no enemy placements. Debug buttons are the only route for spawning ordinary
AI-test enemies. Each summoned AI actor receives a scene-owned controller; basic enemies use
the basic profile and the debug `warden` uses the full profile. Simple pursuit remains a
separate movement system, not a replacement for pattern AI.

## What genuinely runs in the live session

| Area | Live behavior | Verification boundary |
|---|---|---|
| `boss` / `elite` scenes | `createBossArena()` / `createEliteArena()` create field-backed controllers; `stepField()` calls `tickBoss()` while the fight is armed. The full profile supplies scoring, intents, phases and authored chains. | Browser smoke covers arming, telegraphs, HUD and debug controls. Unit field/elite tests cover combat and lifecycle behavior. |
| Manual basic AI | Debug-summoned `training_dummy`, legacy `dummy`, `trial_guard`, `trial_biped`, `trial_quadruped`, `trial_flyer` and `trial_crawler` receive basic controllers with the `cleave`/`quake`/`cross` allow-list. | `tests/unit/live-ai.test.ts` drives the real scene loop, verifies a cast, ordinary damage, telegraph zones and the AI readout. Browser smoke verifies the debug summon button and basic controller. |
| Manual full AI / recursive chains | The debug `warden` receives a full controller. The authored `hook` plan can produce `cleave`, then conditionally `quake` when the player was frozen during the cleave window. | The live-scene unit regression and browser smoke both observe `hook → cleave → quake` and reach quake's active damage window. Browser smoke is automated; a manual playthrough is still a separate acceptance item. |
| Situation and scoring | `buildAiSituation()` reads player distance, obstacle-blocked LoS, disabled state, phase, living adds and memory. `choosePattern()` scores authored patterns with range fit, bonuses/penalties, cooldowns, anti-spam, novelty and seeded jitter. | `tests/unit/ai.test.ts` and field/boss integration tests cover decisions and deterministic replay. |
| Scene-owned AI lifecycle | Regular scenes own controllers separately from the legacy field controller. Chunk suspension retains controller identity; JSON snapshots restore mutable controller state and older snapshots rehydrate controllers from fresh definitions. | Live chunk suspend/reload and session JSON regressions pass. Browser save/restart/load verifies a suspended debug actor and its controller. |
| Inactive status lifecycle | Status durations and due DoT ticks advance on the shared session clock while a scene is inactive, including suspended actors. Movement and AI casting remain paused. | Live and suspended-actor regressions verify DoT damage, duration aging and expiration without loading a distant actor. |
| Ordinary pursuit | `tickEnemyMovement()` moves `enemy`/`boss`/`elite` actors with positive speed toward the nearest living player. Statuses, casts, dodges, locomotion ownership and `speed: 0` remain authoritative; minions keep `tickSummons()`. | `tests/unit/enemy-movement.test.ts` covers pursuit, contact, statuses, casting/rooting, wall navigation and JSON continuation. |
| Projectile combat | `manual` automatic `arc_bolt` fallback and authored frost/surge/tempest shots use swept collisions, obstacles, explicit hit statuses, range/lifetime and session state. | Unit projectile regressions and browser smoke exercise real projectiles. This remains a bounded slice, not a final projectile design. |
| Owned-skill vertical slice | Debug pads in `manual` grant passive `ember_ward`, automatic projectile `frost_bolt` with `chilled`, and the two-step authored `arc_surge → tempest_surge` chain. Acquisition is entry-only, not periodic while standing. | Unit and browser tests cover levels/caps, automatic hits, recursive crafts, trigger cooldowns, scene entry and JSON restore. Production acquisition economy and human balance acceptance remain open. |

## Debug and presentation controls

- **Manual debug summons** expose every AI-test ordinary/boss definition. The map itself does
  not place them. Summoned ordinary enemies use the basic profile; `warden` uses the full
  profile and its current-phase pattern pool.
- **Pattern controls** in the debug menu list the active controller's eligible patterns and
  expose **Force next main**, **Force next background** and **Clear forced patterns**. The
  readout identifies the actor and `basic`/`full` profile. Forced requests cannot bypass an
  ordinary enemy's content allow-list.
- **Scene view** renders danger/safe telegraph geometry and an AI row with actor, profile,
  pattern, stage and chain/intent context when available.
- **Simulation** offers `0.25×`, `0.5×`, `1×`, `2×`, `4×`, and `8×`. Below-1 settings scale
  the fixed-step simulation clock; they are not just rendering labels.
- HP remains textual (`current / max`) in the HUD. Compact four-line actor labels show
  live id, HP, AI profile and base/skeleton without a rectangular background. Large
  actor name/HP plates and health bars are not rendered; metadata stays presentation-only.
  On narrow screens, chunk/zone and other secondary rows are hidden; detailed diagnostics remain in debug.

## Explicitly not implemented

- **Production skill acquisition economy:** the implemented pads are debug/test content.
  Drops, rewards, progression economy and final balance are not implemented by this slice.
- **Final projectile/AAA design:** the swept projectile slice is implemented and live in
  `manual`; broader visual/gameplay design and non-manual content integration remain open.
  Boss `bolt_hit` remains damage data, not the projectile system.
- **Deep AI core:** no open-ended tactical search or planning beyond the authored, bounded
  decision pipeline.
- **Group coordination:** no shared squad strategy or coordinated group decisions. A shared
  summon flow field is navigation, not group AI.
- **Adaptive AI:** no learning from player behavior or adaptation over a campaign. Recent-cast
  memory, cooldowns and novelty are bounded deterministic bookkeeping.
- **Skeleton-specific AI:** primitive assemblies and procedural poses are presentation only;
  they do not constitute skeleton AI. Opt-in locomotion remains an engine component, not an
  activated scene-content feature.

## Verification

- `npm test`: current count is recorded in `PolyDungeon_STATUS.md`; the previous historical
  **363/363** count no longer describes this working tree.
- `npm run typecheck` and `npm run build`: passed.
- Browser smoke: all checks passed with the sandbox Chromium library path
  (`LD_LIBRARY_PATH=/tmp/al2023/lib`), including debug-only manual spawning, AI-controller
  save/restore, the live `hook → cleave → quake` regression, and the owned-skill pad,
  automatic projectile and persistence path. Automated smoke is not a human playthrough.
- Manual in-game checklist: see `MANUAL_TEST_RANGE.md`.
