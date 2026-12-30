# PolyDungeon — technical brief for a clean new chat

**Project identity:** PolyDungeon only. Do not use a numbered `v5` name or continue an interrupted numbered prototype.  
**Status:** requirements and handoff notes, not live balance, not permission to modify the active v4 game.  
**Date:** 2026-12-28 (Europe/Kiev).  
**Empty-workspace warning:** this document is self-contained for **requirements only**. It does not contain the v4 source code, assets, full foundation/classes prototypes, full migration audit, or research documents. If the next chat has an empty workspace, those files are unavailable unless they are transferred separately.

## 1. Non-negotiable decisions

- [REQUIRED] This is a **clean full rewrite** of PolyDungeon: engine, models, and content are to be rebuilt from modular parts.
- [REQUIRED] Build the **engine first**, then build the game brick by brick. Do not start by creating one complete game object or a full-content monolith.
- [REQUIRED] The new project is separate from v4. Preserve `/home/user/polydungeon_v4/` and `/home/user/PolyDungeon_v4.html` as legacy/fallback.
- [REQUIRED] Do not replace, integrate into, or promote anything in the active v4 game as part of this rewrite.
- [REQUIRED] Every candidate must be tested separately and receive separate approval before promotion.
- [REQUIRED] The active game must remain operational while the rewrite is being developed.
- [REQUIRED] If legacy artifacts are transferred, preserve the old parallel foundation, independent `classes/` prototype area, and separate `legacy/` donor archive. They are not live and must not be loaded automatically.
- [REQUIRED] The interrupted numbered prototype in the workspace is scratch, not source material. Do not import it, continue it, or treat it as a foundation.

The v4 standalone must remain unchanged. At handoff its SHA-256 was:

```text
883069f37d5f761af5d0886d39f695cbaf41056178d0dc5343a255a3e12cf7b6
```

Verify this before and after any work that touches the workspace.

## 2. What “rewrite everything” means

Do not wrap the old game and do not merely copy its files into a new folder. Rebuild the following as independent, testable parts:

1. Definitions and registries.
2. Generic entity/actor models and optional components.
3. A common combat-event pipeline.
4. Deterministic simulation loop, movement, collision, and input.
5. Status/effect systems.
6. AI and boss state machines.
7. Rendering and DOM/input adapters.
8. Game content as data, added only after the engine contracts work.

The goal is **composition from parts**, not a god object containing every future feature. A generic actor may have optional components, but rendering, classes, economy, and boss content must not be hard-wired into the core model.

## 3. Suggested module boundaries

These are architectural boundaries, not a demand to create every file immediately:

```text
engine/
  core/       pure definitions, validation, math, combat events
  sim/        actor models, fixed-step loop, movement, collision, statuses, AI
  adapters/   input, renderer, audio, persistence; outside the pure engine
game/
  content/    data-driven enemies, bosses, abilities, items, rewards
  ui/         HUD and menus; never the source of combat rules
tests/
  unit/       pure engine tests, runnable without a browser
  integration/ simulation and browser smoke tests
```

Important contracts:

- Definitions contain data and cross-reference validation, not live game state.
- Models contain gameplay state only; no canvas or DOM dependencies.
- `preview` calculates a result without mutating the target; `apply` mutates through the same result path.
- Direct hits, DoT ticks, minions, deployables, hazards, boss attacks, and counterattacks must eventually use the **same combat-event path**.
- Every damage result retains attribution for a future DPS adapter.
- Presentation and input adapters call the simulation; they do not implement separate combat formulas.

Avoid copying v4 scaling or defense wrappers blindly. The migration audit identified possible double scaling, armor/defense/DoT mismatches, status-cap differences, minion/totem and DPS-wrapper issues, execution context gaps, and boss-phase indexing ambiguity. These are reasons to define clean contracts, not reasons to integrate the old foundation.

## 4. Recommended build order

1. **Freeze scope and preservation.** Confirm that v4 and the standalone remain untouched.
2. **Engine definitions and model interfaces.** Create only the registries and generic model contracts needed next, with validation tests.
3. **Pure combat pipeline.** Implement event creation, preview, application, results, and attribution with unit tests.
4. **Simulation and adapters.** Add a deterministic loop, movement/collision, input, and a minimal renderer adapter. Test pause, restart, and fixed-step behavior.
5. **Minimal vertical slice.** Only after the engine tests pass, add one small playable slice: one player, one enemy, and one readable boss pattern. This is a test of the parts, not a full game.
6. **Content layers incrementally.** Add statuses, AI, minions/deployables/hazards, then boss patterns and UI/economy/classes only as separately scoped layers.

Do not implement the full roster, economy, subclasses, ascensions, or hybrid rewards in the first engine pass.

## 5. Combat and model requirements

### Required independent axes

- Damage types: `physical`, `magical`, `holy`, `cursed`, `pure`.
- Elements and statuses are separate from damage types.
- Execution is a separate effect, not an automatic property of a damage type or hit.
- Minions, deployables, and hazards are future modular actors/systems, not fields forced into one monolithic object.
- Direct element metadata does not silently apply a status; status application must be explicit.

### Pure damage

Pure damage remains limited and situational:

- Prefer `bonus-vs-immune` behavior rather than map clearing.
- Ordinary immunity remains effective.
- Quantity/target limits are mandatory in the foundation proposal.
- Default proposal values are one charge and one target, with a `1.5x` bonus against immune-target matchups; these are **inactive proposal values, not live balance**.

### Execution

Execution must remain separate from ordinary damage:

- Player instant kill is limited to an explicit, telegraphed boss AoE with an escape window.
- Standing in the zone at detonation may be one-shot under that explicit rule.
- Initially no mob trigger or numeric boss values were approved for live play.
- The old `ruleset_approval=accept` applies only to the conservative draft as an **inactive proposal**, including its mob threshold and boss timings. It is not approval of live balance.

The old inactive values that must not be mistaken for new-game balance are: mob threshold `0.20`; boss telegraph `1.0s`; escape window `0.5s`; execution target limit `1`; poison/curse caps `5`.

Exact live formulas, caps, balance, scaling rates, subclasses, ascensions, and hybrid rewards remain undecided or later.

## 6. Soulslike boss fights — new required direction

Boss fights must be **Soulslike encounters**, not only an HP race or a continuous auto-attack arena.

The intended combat loop is:

```text
observe boss → read telegraph → move/dodge into a safe segment
→ survive the deadly attack → punish during recovery/opening → repeat
```

Required design properties:

- **Readable telegraphs:** each dangerous pattern has a clear windup and visible danger information.
- **Counterplay:** the player can avoid lethal attacks through positioning, dodging, or an escape route; there is no unavoidable full-arena lethal attack without an approved exception.
- **Safe map segments:** danger and safety are spatial and pattern-specific. A safe segment is safe relative to a particular attack, not a permanent invulnerability zone.
- **Punish windows:** boss recovery, stagger, or another explicit opening gives the player a chance to counterattack with normal attacks.
- **Catching the boss:** the player must be able to create the necessary position/distance and use the opening; the fight must not require waiting for a random proc.
- **Data-driven patterns:** boss attacks should describe telegraph, danger area, safe response/area, active hit, recovery/opening, and phase constraints.
- **Explicit phase identity:** define phase IDs and indexing in the new engine. Do not inherit v4’s zero-based `e.ph === 1` convention as an implicit contract.
- **Execution remains optional and separate:** the Soulslike loop must work through readable defense and normal counterattacks; it must not depend on instant-kill mechanics.

Exact boss numbers, attack timings, safe-zone geometry, and balance remain to be designed and playtested. The old inactive timings above are not a substitute for this design work.

Minimum boss tests before content is considered complete:

- A telegraphed deadly attack can be escaped into a safe segment.
- Remaining in an explicitly dangerous zone produces the intended result, not an accidental instant kill.
- Recovery creates a usable counterattack window.
- Wrong-phase or escaped-zone contexts do not trigger execution.
- A phase transition cannot skip or duplicate an attack state.

## 7. Classes and roster pause

- `пока отложим создание классов` remains in force.
- Do not use ready-made heroes as a shortcut.
- Future roster drafts must be assistant-generated modular pieces; PoE-like modular pieces are preferred.
- Do not wait for the user to supply hero ideas and do not use ready-made heroes as a shortcut.
- The class pause does not approve the old modular prototype.
- When class work resumes: stronger primary-stat scaling than secondary, ability-specific Melee/Ranged locks, and a custom roster before later subclasses/ascensions/hybrid rewards.
- Exact rates remain undecided. Research and roster documents are proposals only, not adopted mechanics or permission to change the live game.

## 8. Testing and promotion rules

- Keep pure engine tests runnable in Node without DOM.
- Add integration tests for simulation and browser smoke tests for actual rendering/input.
- Test invariants before tuning exact balance.
- Test candidates separately; never promote without separate testing and approval.
- Keep the active v4 game and standalone unchanged during the rewrite.
- Do not claim a full manual playthrough or real-device touch testing unless it was actually performed.

Known regression areas to carry into new tests: double scaling, armor/defense/DoT interactions, status caps, minion/totem behavior, DPS attribution wrappers, execution context, and boss phase transitions.

## 9. Empty-workspace handoff — read first

There are two valid ways to use this brief. Do not confuse them.

### Mode A — requirements-only clean rewrite

Paste/attach this entire document into the new chat. No old source files are required to start designing and building the new engine from requirements.

Limitations:

- The new chat cannot verify that the old standalone is unchanged because the file is absent.
- It cannot reproduce exact v4 behavior, content, assets, or active balance from this brief alone.
- It cannot claim that the old active game or fallback was preserved in the new workspace.
- Do not claim those things without the corresponding artifacts.

### Mode B — legacy reference/fallback also required

In addition to this brief, transfer the old artifacts that are actually needed:

- `/home/user/polydungeon_v4/` — legacy workspace.
- `/home/user/PolyDungeon_v4.html` — authoritative standalone.
- `/home/user/polydungeon_v4/foundation/MIGRATION_AUDIT.md` — if exact migration mappings and regression details are needed.
- Foundation/classes files — only if their exact prototypes are needed as reference, not as live code.

Mark all transferred old material **reference-only / do not edit / do not integrate automatically**. The interrupted numbered prototype and stale backup are not required and should not be transferred as a source of truth.

## 10. Artifact manifest and legacy reference values

Included in this document: project identity, rewrite strategy, modular architecture, build order, damage/execution/pure rules, class pause, Soulslike boss direction, testing rules, and the inactive proposal values.

Not embedded in this document: v4 source code, HTML/JS content, art/audio assets, complete foundation definitions, complete classes/modular prototypes, full migration audit, research documents, or the interrupted numbered prototype.

Reference-only active v4 values at handoff — **do not adopt automatically as new-project balance**:

- boss `10`, mega boss `20`;
- naturally completed wave `2` crystals;
- XP formula: `xpNeed(L)=floor(2*(18+L*14+L*L*2.4))`.

Other workspace artifacts:

- `/home/user/PolyDungeon_v4_workspace_backup.zip` is a stale older backup and excludes foundation files; do not treat it as authoritative.
- `/tmp/PolyDungeon_v4_class_foundation_candidate.html` was an unpromoted candidate; do not promote or use it implicitly.
- v4 handoff/research/plan documents are proposal context, not adopted mechanics or permission to change the live game.

The standalone SHA-256 recorded above is a verification reference only. If the standalone is not transferred, its hash cannot be checked in the new chat.

## 11. Handoff instruction for the next chat

Start by reading this entire document. Use the project name **PolyDungeon**, not a numbered version. Build the engine as small tested parts first, then add the game and Soulslike boss content incrementally. Ask before adopting any exact formula, balance value, class system, or live integration.

If the workspace is empty, follow Mode A unless the user explicitly requests legacy artifacts. Do not assume that paths mentioned in this document are available files.
