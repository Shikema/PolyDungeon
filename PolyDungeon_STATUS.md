# PolyDungeon — живой статус и roadmap

**Этот файл — единственный источник актуального статуса проекта.**
Обновлять его нужно в том же increment, в котором меняется код или контент.

Старые документы ниже остаются как исторические спецификации и журнал решений.
Их числа тестов и чек-листы `[x]` нельзя использовать как текущий статус без проверки
этого файла и кода.

## 1. Правила статуса

Каждая система должна иметь явный уровень интеграции:

- **LIVE** — система подключена к играбельной сцене и проверена не только unit-тестом.
- **ENGINE_ONLY** — код и unit-тесты есть, но ни одна живая сцена её не использует.
- **PARTIAL** — система есть в игре, но её объём, баланс или покрытие ещё неполные.
- **PLANNED** — реализация ещё не начата.
- **DEFERRED** — работа deliberately отложена решением, а не забыта.

Формулировка «реализовано» без указания сцены и проверки считается некорректной.
Например: full boss AI — LIVE в прямых `boss`/`elite` аренах; basic AI и recursive
`followUp.next` — LIVE только там, где они явно подключены: debug-only ordinary enemies
и `warden` в replacement 2.5D chunk map.

### P1 контракт: пассивный skillset, прогрессия и синергии

Ниже зафиксирован контракт и фактический объём vertical slice. Это не утверждение о
финальном балансе, полной loot/currency economy или утверждённом AAA/projectile design:

- Боевые способности работают **пассивно, без ability-кнопок, хоткеев и touch-ability controls**.
  Отдельный выбор награды после комнаты — acquisition UI, а не активация способности.
  Существующий `dodge` остаётся отдельным активным движением, а не способностью с кнопкой.
- Поддерживаются оба режима: постоянные пассивные эффекты и автоматические боевые
  срабатывания по игровым условиям/cooldown. Игрок не вызывает способности вручную.
- Повторное получение способности улучшает её **до явного капа**. Уровень/стаки, кап и
  эффект каждого уровня являются данными и сохраняются в сессии; бесконечного стакинга нет.
- Получение способностей может открывать authored синергии: две или более owned-способности
  объединяются в новый скилл, который сам может участвовать в последующих синергиях.
  Граф рецептов ограничен по глубине и количеству, детерминирован и не порождает все пары
  автоматически. Authored `requiredLevels` задают минимальные уровни входов; inputs не
  потребляются. Рекурсивный AI `followUp.next` — отдельная система, не синергии способностей.
- **Projectile core и типы атак, отличные от ближнего боя, — отдельный фундаментальный
  milestone.** Существующее `bolt_hit` — только damage-definition для boss pattern, не
  projectile simulation и не player ranged attack.

#### Фактический объём vertical slice

| Область | Текущее состояние |
|---|---|
| Ability/projectile runtime | **PARTIAL / LIVE в replacement map** — `attackType: projectile`, swept collision, obstacles, range/lifetime, explicit hit statuses и JSON state подключены к обычному ability pipeline; не финальный projectile design. |
| Player ranged fallback | **LIVE в replacement map** — если `slash` недоступен, `arc_bolt` выбирает ближайшую eligible цель. Это automatic combat, не отдельная player ability. |
| Owned skills | **LIVE (debug-only pads + ordinary release room rewards)** — `ember_ward` passive-only, `frost_bolt` automatic projectile с `chilled`, уровни/origin/depth/cooldowns сохраняются. Room-clear offers приобретают skills через `acquireSkill`; drops, currencies и полная reward economy ещё отсутствуют. |
| Authored recursive synergies | **LIVE (debug-only pads)** — `arc_surge` требует `ember_ward ≥2` и `frost_bolt ≥1`; `tempest_surge` дополнительно требует `frost_bolt ≥2` (и сохраняет base cost `ember_ward ≥2`). Inputs не потребляются; старые уже полученные synergy results сохраняются при load, а level costs gate новые crafts. |
| Engine bounds | **LIVE** — max 12 owned skills, depth 3, 8 crafts, 4 automatic casts/step; recipe levels, caps и trigger cooldowns enforced. |

В этом P1 balance/abuse increment зафиксированы `burning maxStacks: 5` в обоих content
profiles, normalization старых saves и общие boss/elite controller profiles для retained/map/room
сцен. Ordinary release room-clear offers — отдельный live vertical slice; numeric tuning
и ручной playthrough остаются открытым acceptance, а текущая очередь зафиксирована в разделе 5.
Финальный AAA/projectile design, drops, currencies и полная reward economy в этом increment не реализованы.

## 2. Продукт и архитектура

- Браузерная action/RPG: canonical 20×20 chunk test range (4×4 independent cells per chunk)
  plus compact 9×9 run rooms (81 chunks / 1,296 cells), with debug-only boss/elite transitions
  and seeded door transitions; legacy multi-scene hub, portals и old suspended-scene lifecycle удалены.
- Целевой артефакт — автономный HTML для ПК и touch-устройств; native/APK вне скоупа.
- `engine/core`: definitions, validation, events и combat pipeline.
- `engine/sim`: deterministic simulation, explicit `MapRuntime`, movement, collision, statuses, AI и boss controller.
- `game/content`: data-driven map, actors, abilities and boss patterns.
- `game/map-session.ts` + `game/map-persistence.ts`: explicit map session, retained arenas и v2 JSON save/load.
- Explicit-map argument audit: replacement-map movement call sites pass `MapRuntime` explicitly;
  there is no `World.map` or actor-component map attachment. Retained arenas keep the ordinary field loop.
- `game/render`: Three.js runtime; Canvas2D remains an alternate adapter.
- `tests/unit` и `tests/browser`: executable specification and live smoke coverage.

## 3. Интеграционная матрица

| Система | Уровень | Где реально используется / граница проверки |
|---|---|---|
| Full boss/elite pattern AI | **LIVE** | direct `boss` и `elite` арены, а также map/room boss/elite spawns use the shared content controller profiles: phased boss triggers/recovery and phase-less elite parallel threats are preserved through v2 restore |
| Simple pursuit | **LIVE** | replacement map and debug-summoned actors; boss/elite movement is gated by fight/cast state. Ordinary map placements are intentionally empty |
| Basic AI profile | **LIVE (debug-only)** | replacement-map debug-summoned dummy/legacy dummy/Sentinel/Biped/Quadruped/Flyer/Crawler; map-owned basic controller, pattern allow-list, telegraphs and damage |
| Recursive `followUp.next` | **LIVE** | authored `hook → cleave → quake` content in the retained field and debug `warden`; continuation is armed only after the preceding `viaChain` cast |
| Deep AI / group coordination / adaptive AI | **PLANNED** | no implementation |
| Ground/fly locomotion component | **ENGINE_ONLY** | runtime exists; current map content does not activate it |
| Primitive assemblies and procedural view poses | **LIVE** | presentation in map/debug content; four skeleton-backed enemies (Biped, Quadruped, Flyer, Crawler) use optional procedural Three.js mesh geometry with primitive Canvas2D fallback; this is not skeleton AI or external model rigging |
| Canvas2D renderer | **ALTERNATE** | adapter exists; main runtime always uses Three.js |
| Chunk/cell terrain | **LIVE** | canonical 400 chunks × 16 independent cells (6,400 cells), plus 9×9 run rooms (81 chunks / 1,296 cells); canonical elevation/pit/liquid state, timed raise/lower, loaded-chunk rendering, keyboard/debug commands and v2 persistence |
| Session JSON persistence | **LIVE** | explicit map terrain/chunk ownership/loading, canonical actors, retained arenas, map/AI controllers, boss controller and simulation state; projectile/skillset state and compact view metadata are restored deterministically; primitive assemblies stay definition/view-only |
| Non-melee projectile combat | **PARTIAL / LIVE (replacement map)** | automatic `arc_bolt` fallback and authored frost/surge/tempest projectiles use swept hits, obstacles, lifetime/range and combat events; broader projectile design remains open |
| Passive owned skills | **PARTIAL / LIVE (map debug pads + ordinary release room rewards)** | capped `ember_ward` and automatic `frost_bolt`; debug pads remain test content, while ordinary release room-clear offers provide the production acquisition vertical slice |
| Summon limits | **PARTIAL / LIVE (authored enemy encounters)** | Optional per-owner/per-ability/per-spec active-summon caps are enforced by the shared summon/encounter paths; absence means unlimited, zero disables a summoning source, and death releases active slots. `enemySpawnLimit`/`enemySpawned` remains a separate global encounter budget. Cap identity and budget state survive save/restore; final content coverage and balance are still open. |
| Settings / feedback / accessibility | **PARTIAL / LIVE (menu, input and map/field views)** | `polydungeon.settings.v1` persists audio, haptics, `invertControls` and `normal`/`no-flashing`. Browser feedback uses the audio/haptics preferences; inverted movement applies to keyboard/touch including dodge. `no-flashing` suppresses rapid actor/telegraph pulses while retaining static zones and text hints. Browser smoke verifies the bounded behavior; automated narrow-viewport layout checks pass at 320–420 px, while final visual/accessibility acceptance remains open. |
| Minimap | **PARTIAL / LIVE (map, run room and retained arena)** | Canonical live view model supplies hero position/facing, enemies, current doors/locks, active-cast target with nearest-enemy fallback and objective. Unit view-model coverage and browser map/room/arena smoke pass; final visual/manual acceptance remains open. |
| Player information panel | **PARTIAL / LIVE (map, run room and retained arena)** | HP/max HP, broad class/base kit or subclass, level/XP, stats, statuses and cooldowns are rendered from canonical session data. Existing text HUD remains a foundation, not a second rules implementation; final visual/manual acceptance remains open. |
| Circular ability + dodge cooldown animations | **PARTIAL / LIVE (map, run room and retained arena)** | Radial progress uses canonical absolute ability/trigger/dodge timestamps. Automatic abilities and movement controls are unchanged; metadata-only design bindings are not presented as live combat. Final visual acceptance remains open. |
| Player status-effect icons above HP bar | **PARTIAL / LIVE (map, run room and retained arena)** | DOM status badges are placed above the player HP bar and show canonical label, stacks and remaining duration. Browser smoke checks the live chill status and ordering; final visual/manual acceptance remains open. |
| Ability catalog / deterministic offers | **PARTIAL / LIVE (ordinary release room-clear UI)** | immutable catalog metadata and seeded weighted offer generation are covered by unit tests and registered in map/field definitions; the release room adapter now renders saved offers and acquires one through `acquireSkill`, without drops or currencies |
| Ability generator / own roster | **ENGINE_ONLY / DESIGN DEFINITIONS** | six authored blueprints expand into deterministic definitions for explicit/debug and enemy content; they do **not** feed the player offer catalog. Only the approved `ember_ward` and `frost_bolt` entries are player-acquirable offers. Legacy hook/vortex mechanics remain available to their explicit enemy/design paths, not as unapproved room rewards. |
| Player subclass ability structure | **PARTIAL / LIVE (bounded Four Elements, Света + Warrior slices)** | `game/content/hero-kits.ts` defines 4 heroes × 4 kits = 16 kits and 64 unique player-facing subclass bindings; the aggregate hero registry has 68 entries only when the four separate broad-class basic attacks are included. **Маг → Четыре стихии** has persistent rotation state plus automatic bolt, nova and convergence. **Маг → Света** has three bounded active casts; `mag_light_resonance` remains metadata-only. All four Warrior kits — **Берсерк, Страж, Палладин, Метатель топоров** — are live with 4 passives, 8 short-cooldown casts and 4 ultimates, including taunt/pursuit, projectiles, cleanse, scheduler, scene/summon target pools and v2 save/load. Together these cover 18 active casts and 5 persistent rotation/passive rules (23 authored bindings with live behavior); the remaining 41 bindings, including resonance and the other 10 kits, are metadata-only. This is not completion of Mage or the other base classes. Numeric values are provisional; enemy adaptations do not approve additional player mechanics. No class-bound acquisition/rewards or player ability controls are enabled. |
| Base-class 1+2+1 kits | **PARTIAL / LIVE (automated; user-reported manual playtest)** | Four separate base-only kits / 16 automatic abilities are wired into replacement map and retained field code through the existing scheduler/combat pipelines; focused unit coverage and current browser smoke pass. The user reported the manual test as completed; this is not independent verification or numeric-balance/final acceptance. The scope remains base classes only, not subclasses, and the 64 subclass bindings are unchanged. |
| Enemy-only subclass adaptations / unlock encounters | **PARTIAL / LIVE (replacement map release encounters)** | `game/content/subclass-enemy-content.ts` defines 48 enemy-only active abilities (3 per 16 kits), with projectiles, statuses, summons and support effects. `game/content/subclass-unlocks.ts` adds 64 authored unlock actors (3 mobs + 1 named boss per kit). The map loop uses the shared ability AI/encounter pipeline. Release ordinary mobs use only this ability AI; legacy basic pattern mobs remain debug-only, while boss/elite pattern controllers are retained. Numeric values and full content/balance acceptance remain provisional and open. These enemy adaptations do not enable any additional player subclass combat. |
| Hero ability core / basic feedback | **PARTIAL / LIVE (basic attacks + bounded subclass scheduler)** | Four broad classes have automatic class-specific basic attacks through the existing ability/combat pipeline in the replacement map, run rooms and retained field. All four have focused automated verification, including attack/cooldown/XP/save-load, scene pools and browser damage/cooldown; map/field targeting now shares the ability range/LOS/pool contract, including cover regressions. No combat ability buttons are added. The scheduler executes the active Four Elements, Света and Warrior slice casts only; every other subclass binding remains metadata-only. Class-bound acquisition and controls remain unimplemented. |
| Hero progression / release pacing | **PARTIAL / LIVE (class-selected release runs and subclass unlock prototype)** | Four broad classes and base kits are explicitly selected before play; XP, automatic ability tiers, pending manual stat choices, same-kit synchronization, real-switch reset, save/restore and combat-enemy spawn budgets are covered by unit and browser tests. The first release room reuses the authored 1–3 stationary tutorial dummies; subsequent rooms retain release encounter generation and rotate through authored unlock encounters. Qualifying player-side kills advance one persistent counter per subclass and unlock it at the provisional two-kill threshold. The separate ordinary-room skill offer slice is not full loot/currency economy or final ascension design; player-facing subclass combat is limited to the bounded Four Elements, Света and Warrior slices. |
| Legacy abilities/upgrades review | **DESIGN_ONLY** | `PolyDungeon_LEGACY_ABILITY_REVIEW.md` maps the attached old inventory to the current 16 kits and audits the 12 persistent upgrades; proposals are not approved runtime changes |
| Approved subclass ability roster / iterative drafts | **APPROVED DESIGN / PARTIAL / LIVE (bounded slices)** | `PolyDungeon_CLASS_SKILLSETS_APPROVED.md` and `game/content/hero-kits.ts` record all **64 subclass abilities** as approved on 2026-12-30 and requiring implementation; their authored design must not be changed without explicit user approval. `PolyDungeon_CLASS_SKILLSETS_DRAFT.md` remains the iterative user-correction/design companion; `PolyDungeon_CLASS_ABILITY_DESIGN.md` is historical where its IDs or mechanics conflict. Unique draft entries must not be discarded without reconciliation. The **16 ascension ideas**, unlock rules and proposed 50-level cap remain separate unapproved design inputs. The level-30 +1-tier/current-kit mesh remains a provisional runtime prototype, not design approval. |
| Pregame menu / resume / save deletion | **PARTIAL / LIVE (menu/resume; unlock prototype)** | `game/menu.ts` provides four class cards, an explicit base-only start, authored unlock-gated subclass cards with kill progress, settings/reference views, «В бой!» and a same-session Escape/resume path. Direct/debug starts do not save. Save deletion requires two confirmations and preserves the independent `polydungeon.hero-profile.v1` achievements/subclass unlocks. Unlock criteria and balance are still labelled provisional; unlocked-selection and full menu acceptance remain open. |
| Authored recursive skill synergies | **PARTIAL / LIVE (map debug pads)** | bounded `arc_surge → tempest_surge` chain with authored level costs; inputs remain owned and per-session craft/depth/skill caps remain enforced |

## 4. Уже реализовано

### Ядро и боевая система

- Definitions/registries/validation, seeded RNG and deterministic fixed-step simulation.
- Combat events with `preview → apply`, damage/status execution paths and attribution.
- Status modifiers, DoT, cursed/blessed and explicit status removal. `burning` has an authored
  five-stack cap in both map and field content; old snapshots are clamped to current caps.
- Movement, collision, spatial hash, navigation and opt-in line of sight.
- Explicit `MapRuntime` session, authored terrain/liquid pits, zone effects, auto-attack, dodge and touch/keyboard input; retained boss/elite arenas use the ordinary field loop.

### Boss и контент

- Telegraph → active → recovery loop, safe/danger geometry, rotation and multi-stage patterns.
- Boss phases at 60% and 30% HP, deferred transitions, parallel attack slots and leash reset.
- Minions, hazards, deployables, hook/pull, arena modifiers and phase-3 lava.
- Phase-less elite arena using the existing controller and pattern catalog.
- Ordinary/debug pattern AI is connected to the replacement 2.5D chunk map: debug buttons are the only
  source of ordinary enemy placements; each AI actor receives a map-owned controller.
  Basic enemies use `cleave`/`quake`/`cross`; the full debug `warden` uses the authored
  recursive `hook → cleave → quake` chain. Telegraphs and the AI readout use the map view.
- Q3 composite areas, Q5 lava, Q6 charge spikes/temp walls/knockback, Q7 modifiers,
  Q8 perfect dodge and Q10 elite content are implemented within their documented scope.
- Q8 punish stagger: три прямых hit игрока внутри одного recovery window применяют
  content-статус `staggered` и `recoveryCut = 0.75` только обычным мобам (полная
  длительность) и элиткам (ровно 50% длительности через явный `duration` override).
  Боссы иммунны к стаггеру: не накапливают punish hits, не получают статус и не
  замедляют recovery. Hits вне window, blocked/DoT и повторный stagger в том же window
  не считаются. Boss controller не redesign'ится.
- Q9 execution LOS: execution остаётся отдельным `execute`-событием, но blocking obstacle
  между cast origin и целью отменяет hit. Обычный opt-in урон (`bolt_hit`/`hook_hit`),
  persistent ticks и perfect dodge/adrenaline не изменены.
- Post-death menu: Restart → Same hero / Different hero, View death log (уровень/XP на
  момент смерти, локация, время, причина и источник урона) и Exit to menu. Атрибуция
  смерти и fallback для прямого map death сохраняются в v2 save/load.

### Owned-skill vertical slice

- `ember_ward` — passive-only, level-capped outgoing-damage amplification (×1.10 / ×1.20 / ×1.35).
- `frost_bolt` — automatic non-melee projectile that applies `chilled`; upgrades use folded ability data rather than duplicated runtime rules.
- Explicit recipes with level costs: `arc_surge` requires `ember_ward ≥2` and `frost_bolt ≥1`;
  `tempest_surge` additionally requires `frost_bolt ≥2` (and retains the base `ember_ward ≥2` cost).
  Inputs stay owned; results cannot be acquired directly.
- Skill-zone pads in the replacement map acquire/reacquire skills only on a real zone entry. Standing still or loading while already inside does not grant another level; post-restore exit/re-entry is covered. Pads are debug-only test content, not player-facing ability controls.
- **Ordinary release room-clear acquisition — PARTIAL / LIVE:** clearing a `tutorial` or `mob` room creates one room-scoped pending reward with the two currently approved unique seeded offers. The HUD requires one choice before doors open; `chooseRoomReward` validates eligibility/next level and calls the existing `acquireSkill`. A pending choice is rejected while reinforcements or debug summons leave a living enemy, so the room must be cleared again. Pending and claimed snapshots survive explicit v2 save/load, and a claimed room cannot reroll. Merchant, boss, elite, combined and test-mode rooms do not receive this reward. Drops, currencies and boss/rogue rewards remain outside this slice.
- Owned levels, origin/depth, folded passives/overrides, trigger/ability cooldowns and synergy crafts serialize through v2 JSON save/load.
- Skill HUD rows are compact; automatic owned abilities require no input beyond normal movement/combat.

### Глобальный ability pool / offers — PARTIAL / LIVE (release room offers)

- `engine/core/ability-pool.ts` и `DefinitionSet.abilityCatalog` хранят immutable offer definitions:
  `skillId`, family, tags, tier, rarity/weight, logical slots, offer level cap и prerequisites.
  Effects остаются в immutable `SkillProgressionDef.levels`; owned levels/origin/depth/cooldowns
  по-прежнему живут только в runtime `SkillsetComponent` actor и не попадают в catalog.
- `generateAbilityOffers` делает weighted sampling without replacement: по умолчанию до **3**
  уникальных eligible options, stable ordering независимо от registration order, фильтры по
  inventory, prerequisites, caps, tier и slot. Генератор получает отдельный `RNG`; world/layout RNG
  не читается и не изменяется. Если eligible pool меньше, возвращаются только реальные options.
- `SKILL_CATALOG` подключён к map и field definitions для authored `ember_ward`/`frost_bolt`
  и generated roster. Synergy-only `arc_surge`/`tempest_surge` не попадают в ordinary offers
  и остаются authored recipes. Release room adapter использует тот же pool для live choice UI;
  currencies, drops, boss/rogue rewards и ability activation controls по-прежнему не добавлены.

### Ability generator / собственный roster — ENGINE_ONLY

- `engine/core/ability-generator.ts` expanding authored `AbilityBlueprint` records into plain
  `AbilityDef`, `ProjectileDef`, `SkillProgressionDef` и `AbilityCatalogDef`; generation uses
  an isolated seeded RNG and stable blueprint ordering. Bounded rolls vary proposals without
  changing existing balance values or creating runtime state.
- `game/content/ability-blueprints.ts` содержит собственные **6 abilities**, взятые за основу
  legacy-идей из `PolyDungeon_ENGINE_HANDOFF.md`: `hook` (projectile + pull), `gravity_well`
  (caster-centred vortex + pull + chilled), `anchor_chains` (melee + existing immobilizing
  status), `iron_bastion` (passive defense), `windstep` (passive mobility) и `void_pact`
  (passive offense). Authored prerequisites gate selected offers; they do not create automatic recipes.
- `validateAbilityRosterDiversity` rejects duplicate active `attackType` values instead of
  allowing renamed copies. The active roster uses projectile, instant and melee exactly once;
  passive roster covers defense, mobility and offense with distinct modifier effects.
- `AbilityDef.areaOrigin` supports a caster-centred area, while optional `AbilityDef.pull` is
  folded into immediate casts and projectile instances. Pull uses the existing collision-safe
  `pulls.ts` runtime and map/field v2 persistence; it is not a new reward or input system.
  Cone knockback, blink/swap, mirror double, time slow, silence/heal block, projectile reflection,
  buff stealing and wind corridor remain future runtime work rather than fake catalog entries.
- Fixed content seed `20261230` keeps definition ids and generated values stable. Generated
  definitions are registered for explicit acquisition/tests and feed the ordinary release room
  offer UI; the generator itself still creates no drops, currencies or separate reward path.

### Hero progression and class-selected runs — PARTIAL / LIVE

- The pregame menu explicitly selects one of four broad classes and starts base-only. Subclass
  cards stay disabled until an authored unlock exists; the current prototype uses qualifying
  player-side kills against any of the three named mobs or the named boss for each subclass.
  Enemy-only adaptations do not enable player-facing subclass combat mechanics.
- `engine/sim/hero-progression.ts` and `engine/core/hero_progression.ts` implement serializable
  XP/level/stat-choice state, fixed XP rewards, the triangular cost curve, automatic ability tiers,
  same-kit synchronization, real-switch base reset and save/restore. Pending stat choices gate
  simulation. The cap, thresholds and level-30 enhancement remain labeled provisional design inputs.
- Same-kit subclass selection preserves `kitStartLevel`; a real switch starts the new kit at base.
  A level-30 prototype adds one effective tier only to current-kit abilities and selects a themed
  primitive mesh. It does not wire the 16 ascension ideas or settle transfer rules between kits.
- Release encounters are generated without a room cap, target at most 100 combat enemies, permit at
  most one boss/elite and scale HP by `1 + (roomNumber - 1) * 0.10`. The opening room reuses the
  authored 1–3 stationary tutorial dummies so the player can adapt; later rooms keep the release
  encounter ramp. Hazards and other non-combat spawns do not consume the combat budget. Initial
  placement and later summons share counters that survive save/restore; merchants remain neutral-only.
- Direct/test/debug entry does not create a save. «В бой!» starts a release run; Escape opens the
  menu and «Вернуться в забег» resumes the exact unsaved session. Save deletion is double-confirmed
  and leaves hero achievements/profile unlocks intact.

### Hero kit structural core + bounded Four Elements, Света and Warrior vertical slices — PARTIAL / LIVE

- `game/content/hero-kits.ts` contains **16 kits / 64 unique subclass abilities** across Warrior,
  Rogue, Mage and Demonologist. Every kit preserves the authored **1 passive + 2 short-cooldown
  automatic + 1 long-cooldown automatic ultimate** structure; the four base attacks are separate
  and are not counted in the 64.
- `engine/sim/hero-scheduler.ts` provides deterministic target selection, trigger evaluation,
  cooldown planning and automatic-cast dispatch through the existing ability pipeline. Class
  changes replace only the current kit's short/ultimate membership, preserve owned kit passives
  and global skillset state, reset class-bound cooldowns and serialize through world JSON.
- The bounded **Маг → Четыре стихии** slice has live combat: `mag_elements_bolt`, `mag_elements_nova`
  and `mag_elements_convergence` use automatic fire → ice → lightning → void rotation. Bolt/nova are
  elemental area variants; convergence is a four-wave direct-hit ultimate. Timed casts retain
  their selected element, and rotation/proc state survives world and map-session JSON save/load.
- The bounded **Маг → Света** slice adds `mag_light_ray`, `mag_light_heal` and
  `mag_light_last_light` through the same scheduler/combat pipeline. Ray is a holy projectile with
  a blessed hero; cleanse/heal uses an actual-HP per-encounter cap without lifesteal. Last Light
  cleanses, heals and grants a brief damage-reduction shield once per encounter through a serializable
  guard reset at existing encounter boundaries. It has no full heal, invulnerability or untargetable
  phase; `mag_light_resonance` remains metadata-only. Numeric values are provisional playtest values.
  Together with Four Elements and the Warrior slice below, the live slices provide **18 active casts
  and 5 persistent rotation/passive rules** (23 authored bindings with live behavior). The remaining
  **41 bindings**, including resonance and the other 10 kits, stay **`combat: false`** metadata.
  No player ability controls, class-bound acquisition/rewards or other subclass mechanics are enabled.
- Focused roster/scheduler tests cover the complete roster, authored corrections, deterministic
  targeting/cooldowns, corpse-targeted point abilities, class changes/persistence and planning
  for every kit. Dedicated Mage tests cover rotation/RNG isolation, area/status effects, ordered
  ultimate combat events, subclass changes and world/map-session persistence. Dedicated Света tests
  cover scheduler dispatch, ray/bless/no-lifesteal, cleanse and actual-HP cap, Last Light's direct and
  scheduled once-per-encounter guard, v2 save/load and encounter reset.
- The separate Warrior vertical slice enables all four authored kits: **Берсерк, Страж, Палладин,
  Метатель топоров**. It provides four persistent passives, eight short-cooldown automatic casts
  and four ultimates through the normal combat pipeline, including scene/summon-aware targeting,
  taunt/pursuit, outbound/return projectiles, heal-over-time capping and encounter-reset behavior.
  Last Stand and Cleanse can trigger while stunned because they target themselves; other self-targeted
  stunned actions remain blocked, and bosses retain their authored stun immunity. Numeric values are
  provisional playtest values, and enemy adaptations do not approve additional player mechanics.
- Warrior tests cover every active cast, return-hit behavior, procs and passives, v2 save/load,
  stun exception, boss immunity, direct summoned-actor targeting, allied-summon exclusion in map/field
  pools, canonical room-spawn/arena-respawn restoration and taunt/fallback AI. Browser acceptance
  exercised all 12 Warrior casts in the live session, plus the dormant/armed field-boss boundary.
  No player ability controls or class-bound acquisition/rewards were added.

### Enemy-only subclass adaptations and unlock progression — PARTIAL / LIVE

- `game/content/subclass-enemy-content.ts` provides **48 enemy-only active abilities**: two short
  abilities and one ultimate for each of the 16 authored kits. They use the existing ability,
  projectile, status, summon and support-effect pipelines and are available to enemy actors that
  explicitly opt into `ai.profile: 'abilities'`.
- `game/content/subclass-unlocks.ts` defines **64 unlock actors**: three uniquely named mobs and
  one named boss for every subclass. Release rooms route through these encounters; bosses combine
  the authored ability set with the existing hybrid pattern controller. Ordinary release mobs use
  only the authored hero-ability AI; legacy basic pattern mobs are debug-only. Boss/elite pattern
  controllers remain intact. Ordinary mobs, elites and bosses have provisional playtest HP values
  (70 / 105 / 900 respectively).
- The map session registers this content and ticks the shared enemy ability AI and encounter AI.
  Qualifying player-side lethal hits advance one persistent counter per subclass; any of its three
  mobs or its named boss counts once, and the provisional two-kill threshold unlocks the subclass
  in the independent `polydungeon.hero-profile.v1` profile. Room transitions retain the tracker.
- Enemy definitions use their own registry, separate from player combat definitions even when
  authored IDs match. This preserves enemy adaptations without enabling their player bindings.
  Outside the bounded Four Elements, Света and Warrior slices, the remaining 41 bindings — including
  resonance and the other 10 kits — remain `combat: false`.
  Enemy numeric values, unlock balance, final ascension rules, full loot/currency economy and
  human acceptance remain open. Ordinary owned-skill room rewards do not acquire subclass abilities.

### Broad-class automatic basic attacks — PARTIAL / LIVE

- Warrior, Rogue, Mage and Demonologist each have a live automatic class-specific basic attack in
  the replacement map, run rooms and retained field, using the existing ability/combat pipeline.
  All four have focused automated class-selection, attack, cooldown, kill XP/progression and v2
  save/load regressions, plus browser damage/cooldown checks. Warrior additionally verifies front-arc/
  AoE damage and knockback; Rogue verifies two hits; Demonologist verifies cursed damage and no
  implicit status/lifesteal; Mage verifies its automatic bolt kill and in-flight pool persistence.
  Scene target pools are preserved through direct AoE and in-flight projectiles; a dormant field
  boss is excluded until the fight is armed. Map/field target selection now shares `automaticAbilityTarget`
  so authored range, cover/LOS and target-pool rules are checked before the automatic request; cover
  regressions pass in both scenes. The user reported the manual base-class test as completed; independent
  field-specific verification and final acceptance are not inferred.
- These are automatic basic attacks, separate from the subclass bindings and the bounded subclass
  vertical slices. No ability buttons or directional inputs were added; their numeric values are
  provisional. Warrior’s authored cleave remains wide-front, small-knockback and without lifesteal.

### Summon limits and `no-flashing` accessibility — PARTIAL / LIVE

- Optional summon caps are per owner and per ability/spec, with stable identity for authored waves.
  Absence means unlimited; an explicit zero disables that summoning source; death releases active
  slots. Cap and pending-wave state survive world/session save round trips.
- The separate global `enemySpawnLimit`/`enemySpawned` encounter budget remains independent of
  ability caps. Hazards and other non-combat spawns do not consume that combat budget.
- `polydungeon.settings.v1` persists `audio`, `haptics`, `invertControls` and `normal` / `no-flashing`.
  Browser feedback uses the audio/haptics preferences; inverted movement applies to keyboard and
  touch input, including dodge direction. The bounded `no-flashing` presentation mode removes rapid
  actor and telegraph pulses while retaining static zones and text hints; unit and browser checks
  cover this behavior. Automated 320–420 px layout probes pass; final visual/accessibility acceptance
  remains open.
- Touch input keeps the existing movement and DODGE behavior. No unrequested touch-side
  `swapControls` / `setSwapped` preference or live swapped-input wiring was added; `invertControls`
  is a separate persisted preference.

### Инфраструктура и визуал

- Explicit-map v2 JSON persistence for terrain/chunk ownership/loading, canonical actors,
  retained arenas and simulation state. The old suspended-scene lifecycle remains removed;
  chunk loading is only a live terrain/render boundary, not a second actor engine.
- Three.js runtime, primitive rendering, labels, HUD, debug menu and browser build.
- Interactive chunk terrain: `[ ]` raises/lowers the current chunk, `-/+` changes the current
  cell, `V` creates a water pit and `B` restores a cell floor. Debug menu exposes the same
  canonical commands. Elevation uses existing timed `MapRuntime` motion and carries grounded actors.
- Chunk rendering uses a merged heightfield mesh with exposed transition sides and a separate
  liquid batch; only the active neighbourhood is rendered. The full-screen apron is disabled
  for chunk maps to avoid a large software-WebGL overdraw cost.
- Authored water pits are real cell geometry with a recessed bottom, side walls and a visible
  blue liquid surface. The floating `water` label and black-square treatment are removed.
  Canonical depth/liquid-surface metadata and all damage, gravity and respawn rules remain in `MapRuntime`.
- Perspective camera has a user distance slider (`0.35×–3.00×`, default `0.90×`) with reset; close zoom follows the player, while the existing scene/court framing remains the default and high-overview baseline.
- Enemy/elite/boss overhead presentation is bar-only: damaged eligible actors get compact HP bars;
  full/overfull HP and invalid/missing metadata hide the bar. No overhead name/HP text plates are rendered.
  Player HP remains textual in the HUD; textual actor metadata remains available to debug adapters.
- Validation for the bounded Света increment: **582/582 unit**, typecheck and production build passed.
  Browser smoke was attempted but could not launch because the Playwright Chromium executable is
  unavailable in the sandbox; browser and manual acceptance remain open.

### Последний follow-up

- Compact run rooms use opposite-side door arrivals (`right → left`, `left → right`,
  `north → south`, `south → north`), living-enemy door gating and save/load position restoration.
- Deterministic combat/performance refactor keeps canonical actor membership, fixed-step state
  identity and reusable targeting/collision/projectile buffers without persistent player-actor or
  global pattern caches.
- Boss recovery repositioning uses the existing movement/AI path; new cast starts wait
  for the recovery window while existing parallel casts finish.
- Legacy visual-only boss-room pits are removed. Boss/elite arenas expose no pit zones;
  the replacement map's authored water pit is real MapRuntime terrain with gravity,
  liquid damage and safe respawn, not a presentation-only depression.
- Map-only debug deformation creates temporary wall segments with a 1.8 second TTL,
  collision/navigation support, expiry invalidation and v2 save/arena-return handling.
- Combat/status stacks now preserve explicit stack counts, caps and fresh expiry state;
  boss temporary walls are owner-scoped and removed only with their fight.
- Movement keeps final wall/bounds constraints without reintroducing actor overlap in
  tight corridors; the large-scene spatial hash follows sequential moves and membership.
- Temporary geometry invalidates cached flow fields immediately. Retained arena summon
  TTLs and status/DoT state use the ordinary field clock; the removed chunk/suspended
  scene lifecycle is not part of the replacement map contract.
- Arena-return auto-attack coverage repositions the player before checking the shared
  slash cooldown, so the test measures combat rather than authored spawn distance.
- Phase-less elite execution nova now owns its cast slots until recovery: no new
  parallel telegraph can contaminate the spawned safe circle, and nova waits for an
  already-live parallel cast instead of overlapping it. The circle remains safe, while
  leaving it still triggers the intended execution. Legacy boss scheduling is unchanged.
- P0 persistence/assembly boundary is verified: Actor/world snapshots retain gameplay
  state and `defId`, not a duplicate assembly; a map/arena session round-trip restores HP
  and the primitive view parts from fresh definitions.
- P1 balance/abuse review: authored recipe level costs, bounded burning stacks (including
  old-save normalization), and shared boss/elite controller profiles are covered by new
  regressions. Numeric combat tuning and human balance acceptance remain open.

## 5. Единый план разработки — единственный живой источник

**Этот раздел — единственный живой источник плана, приоритетов и GitHub audit.** Старые документы,
чек-листы и changelog ниже/в других файлах — исторические спецификации, а не параллельные очереди.
Порядок обязателен: **базовые классы → глубокий GitHub audit → один consolidated plan → следующий
продуктовый vertical slice**. Не перескакивать на loot/currency economy, Deep AI или новый UI до завершения
предыдущего этапа.

### 0. Player HUD/UI и procedural enemy mesh increments

**Предыдущий этап (2026-12-30):** для каждого базового класса зафиксирован отдельный полный
набор **1 passive + 2 short automatic abilities + 1 ultimate** в
`PolyDungeon_BASE_CLASS_KITS_APPROVED.md` — всего четыре kit / 16 abilities, отдельно от
утверждённых 64 subclass bindings. Четыре существующие basic attacks остаются отдельными
live definitions; новые abilities не добавляют buttons, hotkeys или touch ability controls.
Runtime wiring находится в replacement map и retained field, а approved subclass roster не изменён.
Scope остаётся **base classes only, not subclasses**.

**Ручной тест базовых классов:** пользователь сообщил «Ручной тест я провёл». Это зафиксировано
как user-reported completion, а не независимая проверка агентом и не финальное acceptance.
Numeric balance и полное base-class acceptance остаются открытыми; зелёные automated tests сами по
себе таких выводов не дают. Ранее найденный targeting defect по-прежнему фиксируется regression:
map/field и ability runtime используют общий `automaticAbilityTarget` для team, target pool, range,
LOS и deterministic tie-breaking.

**Текущий этап:** связанный UI-slice добавляет DOM-free canonical view model и browser adapter для
minimap, player information panel, circular ability/dodge cooldown progress и status icons above the
player HP bar. Presentation читает canonical session/view data и не меняет combat или input mechanics.

**Состояние: PARTIAL / LIVE (automated + browser smoke; final visual/manual acceptance open).**
Map, run room и retained arena подключены; unit и browser проверки проходят. Финальная визуальная
и ручная acceptance HUD не объявляется завершённой только потому, что tests зелёные.

**Текущий increment — visual-only replacement старого HUD:** по прикреплённому screenshot текущий
player HUD заменён сеткой «панель героя слева, миникарта справа; пассивки и DPS ниже». Legacy
`.hud` скрыт только когда новый panel активен. Canonical automatic combat и input не изменены;
старые summon/auto-toggle/dodge/system/debug controls, hotkeys и второй input system не добавлены.
Показываются только реальные owned/live passives; metadata-only bindings исключены. DPS остаётся
`—` с пояснением, пока канонического damage-history tracker нет. Скриншоты replacement layout
осмотрены на 320, 360, 390, 420 и 1024 px; ручная acceptance пользователем отдельно не подтверждена.

**Текущий mesh increment (user-approved scope):** по решению пользователя enemies first — четыре
уже написанные skeleton hierarchy (Biped, Quadruped, Flyer, Crawler) получают procedural Three.js
mesh geometry через optional data-only `proceduralMesh` metadata. Primitive shapes остаются fallback,
а Canonical actor state, sockets, facing, procedural animation и gameplay не изменены. Sentinel и
остальные enemy assemblies не включены в этот bounded increment.

### 1. ЗАВЕРШЕНО — глубокий GitHub audit

Audit snapshot: `main` = `fabeacfb3cb465adf3f872c44b689c22333cbfd0` (merge of PR #46), до коммита этого
increment. Код current branch в этот момент имел то же tree, что и `main`.

- **Issues / PRs:** actual non-PR issues — **0 open, 0 closed**; open PRs — **0**; все **45 PR merged**.
  Latest audited PR: [PR #46](https://github.com/Shikema/PolyDungeon/pull/46). No open GitHub
  issue/PR requirement was found at this snapshot.
- **Branches / unmerged work:** all six `arena/*` branches (five historical plus the current session branch)
  were compared with `main`; each has `ahead_by = 0` and no unique commits. There is no unmerged code in
  those branches. They are housekeeping candidates only, not a reason to delete or rename the fixed current
  session branch.
- **CI / deployment:** [run 53226130479](https://github.com/Shikema/PolyDungeon/actions/runs/53226130479)
  and all **46/46** returned Actions runs are `success`; latest build and Pages deploy both succeeded on
  `main`. This is deployment evidence, not a substitute for manual in-game acceptance.
- **PR checks:** the workflow triggers only on `push: main` and `workflow_dispatch`; PR #46 therefore has
  no reported checks (`[]`), which is absence of checks, not a failed test run. Add pull-request CI as the
  first audit follow-up; keep browser smoke explicit about its Chromium prerequisite.
- **Security signals:** Dependabot alerts are disabled for the repository; code-scanning and secret-scanning
  APIs returned access errors with the available integration. No “clean security” claim is made. A separate
  repository-settings audit is required if those signals are in scope.
- **Code/docs findings:** the base-attack targeting defect above is fixed with regressions. The workflow
  comment's hardcoded unit count and old unmarked architecture snapshots were documentation drift; they are
  normalized in this increment without turning historical design documents into new plan sources.

### 2. ОБЯЗАТЕЛЬНЫЙ PLAYER HUD/UI VERTICAL SLICE

**Состояние: PARTIAL / LIVE (automated + browser smoke; final visual/manual acceptance open).** Один связанный
UI-slice реализован с DOM-free canonical view model и browser adapter в map, run room и retained arena.
Existing text HUD, HP/status rows and cast feedback remain foundations; the new adapter does not duplicate
combat rules or create a second simulation.

1. **Minimap — implemented in this slice.** Live map/room/arena view with hero position and facing,
   enemies, current doors/locks and canonical active-cast target/nearest-enemy fallback plus objective.
   It reads canonical session/view data and never maintains a divergent map state.
2. **Player information panel — implemented in this slice.** HP/max HP, broad class, base kit or current
   subclass when present, level/XP, useful stats and combat-status/cooldown information. Missing progression
   is displayed as unavailable rather than invented.
3. **Circular cooldown animations for abilities, including dodge — implemented in this slice.** Radial progress
   uses canonical absolute ability/trigger/dodge timestamps for every displayed live entry (basic, subclass
   and owned skills where shown). Metadata-only design bindings are omitted, not presented as live combat.
   Automatic abilities remain automatic; dodge remains the existing movement action. No ability buttons,
   hotkeys or second input system were added.
4. **Status-effect icons above the hero HP bar on the player information panel — implemented in this slice.**
   Canonical active statuses show label, stacks and remaining duration **above the player HP bar**; they are
   not enemy overhead HP bars.

Acceptance coverage includes desktop/touch browser smoke, map/room/arena transitions, v2 save/load,
`no-flashing`, and 320–420 px narrow viewport checks. Unit view-model tests and browser smoke pass; final
visual/manual acceptance and numeric balance remain explicit and open.

### 3. Audit follow-ups и оставшийся backlog

- **Next engineering after the HUD slice:** add pull-request CI for typecheck/unit/build and make the workflow
  comments independent of hardcoded test counts. Review repository security settings separately; no alert
  result is inferred from inaccessible APIs.
- **Manual acceptance / balance:** the user reported the base-class manual test as completed; retain that
  as user-reported evidence, not independent verification. Numeric damage/status/modifier/cooldown tuning,
  elite balance, summon-cap, final HUD visual acceptance and `no-flashing` visual acceptance remain open.
  Q8 stagger and Q9 LOS stay within their already scoped behavior.
- **P1 economy:** room-clear acquisition and reinforcement claim guarding are already implemented. Full
  loot/currency economy, drops and boss/rogue rewards remain separate and are not silently opened by the UI
  or base-class work.
- **P2 content/progression:** Q4 bleeding from dangerous-zone movement, full enemy roster/constructors and
  Q11 rogue rewards require an approved economic/progression design. Only the bounded Four Elements,
  Света and Warrior runtime slices have live player subclass combat; all other bindings remain
  metadata/design only, and enemy adaptations do not enable them.
- **P3 future milestones:** Deep AI core, skeleton AI/full rigs/external models/vertical flight, and
  audio/PWA/offline/full mobile shell/settings/codex. Native/APK packaging remains outside scope.
- **Отдельная очередь meshes — PARTIAL / LIVE для четырёх skeleton enemies:** по explicit user decision
  текущий increment начинается с enemies: Biped, Quadruped, Flyer и Crawler имеют procedural Three.js
  mesh. Meshes для всех hero classes и abilities, остальных enemies, elites и bosses ещё не начаты;
  external model rigging remains a separate future milestone.

Completed integration foundations — live map, basic/recursive AI, canonical persistence/assembly and
room/arena flows — are recorded in section 4 and are not repeated as current backlog.

## 6. Процесс работы — studio rails

1. **Одна идея → одна scope note в этом файле.** Идею пользователя сначала фиксируем,
   затем согласовываем объём; критика или адаптация не заменяют согласование.
2. **Вертикальный срез вместо параллельных систем.** Новая механика должна быть
   подключена к существующей карте и проверена в игровом цикле.
3. **Definition of Done:**
   - live integration указана явно, либо работа помечена `ENGINE_ONLY`;
   - unit tests, typecheck, build и browser smoke пройдены;
   - для игровой механики выполнена ручная acceptance-проверка;
   - статус, приоритет и changelog обновлены в этом же increment.
4. **Не перескакивать на новую систему.** Если предыдущий слой ещё не интегрирован,
   новая идея попадает в backlog с приоритетом, а не становится неявной заменой работы.
5. **Отдельно фиксировать решения.** Deferred, rejected и engine-only состояния не
   должны превращаться в «готово» без явного решения пользователя.
6. **Read-first onboarding для каждого нового агента.** До первого edit нужно прочитать
   `AGENTS.md`, этот статус и все соответствующие design/runtime-файлы. Если проект незнаком, агент
   должен спросить: «Я впервые тут. Пока ничего не меняю. Могу сначала полностью ознакомиться
   с проектом?» и дождаться подтверждения, когда задача не запрещает такой вопрос.
7. **Approval freeze для сабклассов.** Все 64 текущих bindings утверждены и требуют
   реализации. Нельзя менять их authored ID/названия/слоты/механики без явного подтверждения
   пользователя и old/new diff. `combat` меняется только при реальной реализации; enemy-side
   adaptations не дают права менять player design.

## 7. Manual acceptance — минимальный набор

- Replacement map boots directly; debug boss/elite transitions work without legacy portals or instant-bounce.
- Map chill/burn/damage/safe zones apply status/damage/safe effects through the combat pipeline;
  burning stops at five stacks, including after loading an older snapshot.
- Boss arena arms, telegraphs, phases, summons and leash reset work in the retained field loop.
- Test range starts empty of ordinary enemies; debug buttons summon basic-AI ordinary enemies
  and the full-AI `warden`. Verify `hook → cleave → quake` with a frozen target; boss/elite
  arenas retain their separate fight/leash rules.
- Dodge works with keyboard and touch; attack remains automatic.
- Legacy boss/elite visual pits are absent. The authored test water pit causes gravity,
  liquid damage and safe respawn; walking into it must not carry the player through the far floor.
  Visually it must read as a recessed 2.5D water opening with side walls and a liquid surface,
  not a black square or a floating blue `water` label.
- Map deformation walls expire, reopen navigation and survive v2 save/arena-return handling.
- Chunk map: `[ ]` and `-/+` change real canonical elevation and rendered heightfield in
  real time; `V`/`B` toggle water/dry pit/restore cell. Verify independent neighboring cells,
  grounded actor Z, water damage/respawn and v2 save/load of heights and loaded chunks.
- Map skill pads: verify `ember_ward` passive levels, automatic `frost_bolt` hits/chill,
  level-gated recursive crafts, cap/cooldown behavior and a compact Skills HUD; no ability
  buttons are added.
- Run-room doors: living enemies block direct and physical exits; after clearing them, every door
  arrives on the opposite side without reusing the default spawn or retriggering a door. Save/restart/load
  preserves the route and arrival position.
- Ordinary release room reward: verify up to three unique offers (currently the two approved catalog
  entries), one explicit acquisition, door gating until choice, pending/claimed v2 restore, no duplicate
  reward after loading, no claim while reinforcements are alive, and no reward in merchant, boss, elite,
  combined or test-mode rooms.
- Save/restart/load during active projectiles and owned-skill progression: levels, origin/depth,
  cooldowns, craft count and remaining projectile flight must continue correctly. Explicitly
  verify that a v1 scene save is reset with a notice rather than adapted.
- Release unlock encounters: verify the three named mobs and named boss, one qualifying kill per
  target, the shared per-subclass counter, the two-kill unlock threshold and persistence across
  room transitions and save deletion. This does not accept player-facing subclass mechanics.
- Summon limits and `no-flashing`: verify an authored cap in a live encounter, an unlimited default,
  the independent global spawn budget, and static zones/hints without rapid pulses. The final 320–420 px
  layout probe found no horizontal overflow; final visual acceptance remains open.

> **Status:** automated unit coverage for the skill slice, ordinary release room rewards, enemy-only
> adaptations, summon limits and browser map/projectile/persistence checks have passed. The separate
> base-class manual playtest was reported completed by the user; no additional coverage is inferred for
> this skill slice, and this is not independent verification or final acceptance. Other player-facing
> subclass mechanics, final balance/visual acceptance and full loot/currency economy remain open.

## 8. Текущая проверка

### Procedural enemy mesh increment (2026-12-30)

- `npm test` — **619/619** unit tests passed, including procedural geometry, metadata validation,
  cloning/JSON safety and all four skeleton content integrations.
- `npm run test:browser` — **68/68** browser smoke checks passed with Playwright Chromium.
- `npm run typecheck` и `git diff --check` — passed.
- `npm run build` — passed (`release/polydungeon.html`, **1,123,783 bytes**; ignored artifact).
- Temporary Playwright visual probes summoned all four skeleton enemies; screenshots were inspected
  at `/tmp/polydungeon-enemy-meshes-row2.png` and `/tmp/polydungeon-enemy-meshes-clean2.png`.
  No page/console errors occurred. These are procedural presentation meshes, not final external rigs.

### Предыдущий snapshot — visual-only HUD replacement (2026-12-30)

- `npm test` — **616/616** unit tests passed.
- `npm run test:browser` — **68/68** browser smoke checks passed with Playwright Chromium.
- `npm run typecheck` и `git diff --check` — passed.
- `npm run build` — passed (`release/polydungeon.html`, **1,111,326 bytes**; ignored artifact).
- Final screenshots inspected at **320, 360, 390, 420 and 1024 px**. At 320/360 px the HUD root is
  **181 px** high and `scrollWidth == innerWidth`; no horizontal overflow was found. The replacement
  preserves canonical input/automatic combat and adds no old gameplay/debug controls.

### Ещё более ранний snapshot

На момент предыдущего обновления документа:

- `npm test` — **612/612** unit tests passed. Coverage includes the separate four base-class 1+2+1 kits,
  their automatic reactions/cooldowns/cast control/projectile interception and base-only progression, plus all four
  base-class selection and automatic attack/cooldown/kill-XP/save-load paths in map and retained field, every Warrior active cast
  and persistent passive, returning-hit/proc/healing/reset behavior, faction-filtered canonical scene/summon
  pools, room-spawn and arena-respawn restoration, Rogue two-hit damage, Demonologist cursed/no-status/
  no-lifesteal damage, Mage bolt kills, scene target pools, timed-cast revalidation/JSON restore,
  self-centred AoE filtering and persisted projectile pools. Cover regressions prove that a closer hidden
  target does not block a valid Mage target in either scene; the authored-range regression proves the same
  selection rule in the map. Room-clear offers also reject claims while reinforcements are alive. The
  bounded Mage rotation/RNG isolation, every bolt/nova element, ordered
  convergence waves and the following bolt, subclass changes, separate player/enemy registries with matching
  IDs, and the existing progression/catalog/combat/map regressions also pass. HUD view-model regressions cover
  canonical HP/status/absolute cooldowns, map/room/arena minimaps, metadata-only ability filtering, active-cast
  targets, v2 restore and no-flashing data. New boundary regressions prove
  that transferred boss/elite arena players and restored pending casts cannot activate boss-pool abilities,
  that v2 restore preserves the same boundary for basic, owned-skill and authored-kit casts, that acquisition
  APIs do not treat boss/enemy ability IDs as player skills, and that missing or enemy-backed player definitions
  never fall back to an enemy adaptation.
- `npm run typecheck` — passed.
- `npm run build` — passed (`release/polydungeon.html`, **1,106,804 bytes**; ignored artifact).
- `npm run test:browser` — **67/67 browser smoke checks passed** with Playwright Chromium **158.0.8127.0**.
  This covers the current release boot, all four class basic attacks/cooldowns, map/projectile/persistence,
  retained arena flows and the new HUD DOM/canvas behavior, including dodge radial progress, status icons
  above HP and narrow-viewport overflow/HUD-control overlap checks. Focused unit tests remain the evidence
  for individual base-kit reactions. A separate final layout probe at 320, 360, 390 and 420 px found no page
  errors, horizontal overflow, menu clipping or HUD/control overlap.
- `git diff --check` — passed.
- Open verification: all four base-attack and separate base-kit automated paths are complete, including
  deterministic v2 save/load of proc state, the dedicated Warrior `war_base_motion` regression and Chromium
  smoke. The user reported the manual base-class test as completed; this is not independent verification.
  This does not expand any subclass kit. Warrior/Mage numeric balance and final acceptance, final ascension
  rules, other subclass mechanics, full loot/currency economy and final HUD visual/manual acceptance remain
  open. The four HUD/UI features in section 5 are implemented to the stated vertical-slice scope, not declared
  finally accepted.
- The prior deterministic 65-step stress comparison retained SHA-256
  `6938e7f32c228957b28fe8f7d4d1b4fe5934958ad05b02277c1518b1d16da2b9`; it was not rerun for this slice.

Числа в старых документах являются историческими снимками, а не текущим контрактом.

## 9. Changelog

Записи ниже — исторические снимки increments; актуальные статусы, границы и открытые пункты
находятся в разделах 3–8.

- **2026-12-30 — procedural enemy meshes для четырёх skeleton actors:** добавлены renderer-neutral
  `proceduralMesh` metadata и cached Three.js geometry (`capsule`, `faceted`, `wing`, `shell`, `shard`)
  для Biped, Quadruped, Flyer и Crawler; primitive shapes сохранены как Canvas2D/old-data fallback.
  Gameplay, sockets, facing и procedural animation не изменены. Проверки: **619/619 unit**,
  **68/68 browser smoke**, typecheck, production build (**1,123,783 bytes**) и `git diff --check`;
  visual probes с summoned enemies прошли без page/console errors.
- **2026-12-30 — visual-only replacement старого HUD:** заменён текущий player HUD сеткой из
  attached screenshot (hero/minimap, passives/DPS); legacy HUD скрыт только при активном new panel.
  Canonical automatic combat/input не изменены, старые controls и второй input system не восстановлены,
  unsupported DPS отображается как `—`. Проверки: **616/616 unit**, **68/68 browser smoke**, typecheck,
  production build (**1,111,326 bytes**) и `git diff --check`; mobile/desktop screenshots осмотрены.
- **2026-12-30 — mandatory player HUD/UI vertical slice:** добавлены DOM-free canonical view model
  `game/player-hud.ts` и browser adapter `game/player-hud-ui.ts`; minimap, player panel, radial ability/dodge
  cooldowns и status icons above HP подключены к map, run room и retained arena. Metadata-only subclass
  bindings не отображаются как live combat; combat и input mechanics не изменены. Проверки: **612/612 unit**,
  **67/67 browser smoke**, typecheck, production build (**1,106,804 bytes**) и `git diff --check`. Пользователь
  сообщил о завершении отдельного manual test базовых классов; это user-reported evidence, не финальное
  acceptance или утверждение numeric balance. Финальная visual/manual acceptance HUD остаётся открытой.
- **2026-12-30 — boss-pool/player registry boundary audit:** уточнён состав roster: **64 subclass bindings + 4 separate broad-class basic attacks = 68 aggregate bindings**; отдельные base-kit bindings (16) и enemy adaptations (48 + одна enemy-only hazard) в этот счётчик не входят. Найден и исправлен путь, где transferred player без actor definition could activate shared boss abilities: player access now fails closed, kit/base-kit resolution never falls back to enemy definitions, transferred players retain their explicit player allow-list, enemy-backed defIds cannot authorize player casts, and restored pending casts are revalidated. Approved rosters and numeric balance are unchanged. Проверки: **605/605 unit**, typecheck, production build (**1,093,535 bytes**) и `git diff --check`; browser smoke по-прежнему требует Chromium.
- **2026-12-30 — separate automatic base-only 1+2+1 kits:** добавлены четыре base-only kit / 16 abilities
  в `PolyDungeon_BASE_CLASS_KITS_APPROVED.md`, separate content/runtime/balance files и focused regressions.
  Warrior Reach/Iron Front, Rogue combo/killchain/Flurry, Mage charges/reserve/barrier/Timelock и
  Demonologist Dread/Roar/Counter/Chaos подключены к существующему map/field scheduler и combat pipeline.
  Fixed legacy-cooldown refund synchronization, scene-pool filtering for Dread, resolved-basic Iron Front
  targeting, and no-proc guards for a completely dodged cleave and stale base state after a subclass transition.
  Added deterministic v2 save/load and subclass-boundary regressions. The frozen roster is exactly 64 subclass
  bindings plus four separate basic attacks (68 aggregate bindings); the separate 16 base-kit bindings are not
  included, and explicit subclass scheduling is unchanged. Numeric balance remains provisional. Проверки: **600/600
  unit**, typecheck, production build (**1,092,833 bytes**) и `git diff --check`. Browser smoke для этого
  increment blocked by missing Playwright
  Chromium; manual playthrough/numeric balance acceptance остаются открытыми; commit/push/merge не выполнены.
- **2026-12-30 — approved subclass roster freeze and agent read-first protocol:** добавлены
  `AGENTS.md` и `PolyDungeon_CLASS_SKILLSETS_APPROVED.md`. Зафиксированы все **64 current
  subclass bindings** как approved design, требующие реализации; устаревшие conflicting
  design tables помечены историческими. Текущая задача — отдельный дизайн полных базовых
  классов (`passive + 2 short + ultimate`), а не изменение сабклассового roster. Это
  documentation/comment-only increment; gameplay values не менялись.
- **2026-12-30 — base-class targeting, GitHub audit and unified plan:** map/field basic attacks now select
  targets through the shared ability range/LOS/pool contract; cover and authored-range regressions pass and
  browser smoke covers all four classes. Completed the GitHub audit at the PR #46 snapshot (45 merged PRs,
  no open issues/PRs, no unmerged branch commits, successful Actions history) and consolidated the development
  queue in section 5.
  Минимап, панель информации игрока, круговые cooldown анимации способностей включая dodge и иконки статусов
  над HP-баром героя являются обязательными `PLANNED` UI работами, а не implemented features. Проверки:
  **575/575 unit**, **63/63 browser**, typecheck, production build (**1,065,300 bytes**) и `git diff --check`.
  Manual playthrough and numeric balance remain open.
- **2026-12-30 — P1 room-reward abuse hardening:** pending room-clear offer больше нельзя приобрести,
  пока в комнате есть живой враг или debug-summon; после повторной зачистки сохранённый choice работает
  обычным путём. UI явно переключается на повторную зачистку и блокирует кнопки, а документация
  различает default cap до трёх offers и текущие два approved catalog entries. Проверки: **571/571 unit**,
  **59/59 browser**, typecheck, production build (**1,065,504 bytes**) и `git diff --check`. Numeric
  balance и ручной playthrough остаются открытыми.
- **2026-12-30 — bounded Warrior vertical slice:** добавлены четыре authored Warrior kits с 12
  активными automatic cast и четырьмя persistent passives через общий combat/scheduler pipeline:
  bleed/AoE, taunt/pursuit, self-cleanse/capped healing, holy statuses и returning projectile.
  Canonical scene/summon target pools now exclude allied and neutral actors in both map and retained
  field paths; room transitions and arena respawn restore fresh canonical targets/player state.
  Enemy-only adaptations remain separate. Проверки: **570/570 unit**, **58/58 browser**, separate
  live smoke всех 12 Warrior casts и dormant/armed boss boundary, typecheck, production build
  (**1,064,769 bytes**) и `git diff --check`. Numeric balance и ручной field/playtest acceptance
  остаются открытыми.
- **2026-12-30 — four base-class attack slices:** проверены автоматические пути всех четырёх базовых
  классов: выбор класса, attack/cooldown, kill XP/progression и v2 save/load. Warrior: front-arc/AoE
  damage и small knockback; Rogue: two hits; Demonologist: cursed damage без implicit status/lifesteal;
  Mage: automatic bolt kill и in-flight projectile pool. Scene target pool сохраняется в direct AoE и
  in-flight projectile; dormant field boss не получает урон до arm fight. Subclass mechanics и authored
  Warrior balance не изменены. Проверки: **552/552 unit**, **58/58 browser**, typecheck, production
  build (**1,048,813 bytes**) и `git diff --check`. Ручное playtesting разных attack rhythms и retained
  field adapters остаётся открытым.
- **2026-12-30 — bounded Mage vertical slice:** завершён automatic slice **Маг → Четыре стихии**.
  Persistent deterministic rotation fire → ice → lightning → void для bolt/nova, четыре ordered
  direct-hit waves convergence, statuses, subclass-change preservation и world/map-session JSON restore.
  Player combat definitions отделены от enemy adaptations с теми же IDs; остальные 60 subclass abilities
  остаются metadata-only. Generated blueprint roster не попадает в player offers. Проверки: **539/539 unit**,
  **57/57 browser**, typecheck, production build (**1,047,939 bytes**) и `git diff --check`. Numeric balance
  остаётся provisional; следующий обязательный шаг — полный тест всех четырёх базовых классов.
- **2026-12-30 — ordinary release room acquisition:** добавлен room-scoped vertical slice
  production skill acquisition: после зачистки `tutorial`/`mob` rooms генерируются до трёх
  детерминированных offers с отдельным RNG, HUD требует один выбор через `acquireSkill`, а двери
  остаются заблокированными до claim. Pending/claimed состояние сохраняется в v2 JSON и не даёт
  повторной награды; merchant, boss, elite, combined и test-mode rooms не затронуты. Drops,
  currencies, Q11 rogue reward и player subclass combat не добавлены. Проверки: **522/522 unit**,
  **49/49 browser**, typecheck, production build (**1,031,048 bytes**) и `git diff --check`.
  Numeric balance, full loot/currency economy и ручное acceptance остаются открытыми.
- **2026-12-30 — release enemy AI roster:** исправлено смешение AI-контрактов в release rooms.
  Обычные release-мобы теперь используют только authored hero abilities; legacy basic pattern mobs
  убраны из release pool и остаются debug-only. Boss/elite pattern controllers сохранены. Manual mage
  check выявил problem, добавлена integration regression для ordinary-mob AI и special patterns.
  Проверки: **516/516 unit**, **46/46 browser**, typecheck, production build и `git diff --check`.
  Fresh manual mage/balance acceptance остаётся открытым.
- **2026-12-30 — release onboarding:** первая release-комната теперь использует authored tutorial:
  1–3 стационарных манекена без AI-контроллера вместо генерации обычного release-отряда. Следующие
  комнаты сохраняют текущую release-формулу и difficulty ramp. Добавлена deterministic regression
  для начального roster, transitions и последующего counts. Проверки: **515/515 unit**, **46/46 browser**,
  typecheck, production build и `git diff --check`. Ручной balance acceptance остаётся открытым.
- **2026-12-30 — enemy-only subclass encounters / progression prototype:** добавлены 48 enemy-only
  active abilities, 64 authored unlock actors (три моба и именной босс на сабкласс), shared enemy
  ability/encounter AI в replacement map и release rooms, а также persistent per-subclass kill counters
  с предварительным порогом `requiredKills = 2`. Четыре базовых класса получают автоматические
  basic attacks через существующий combat pipeline. Player-facing 64 subclass bindings остаются
  `combat: false`; числовые значения enemy, player mechanics, production acquisition economy,
  финальный ascension design и баланс не закрыты.
- **2026-12-30 — summon limits and `no-flashing`:** добавлены optional per-owner/per-ability/per-spec
  summon caps с unlimited default, explicit zero и release slots на death; глобальный
  `enemySpawnLimit`/`enemySpawned` остаётся отдельным бюджетом. Добавлен persisted `no-flashing`
  режим, убирающий rapid pulses, но сохраняющий static zones и hints; также синхронизированы
  persisted audio/haptics/invertControls и browser feedback. Touch-side `swapControls` /
  `setSwapped` не добавлен. Reproducible Chromium setup записан в `BROWSER_TESTING.md`.
  Проверки: **514/514 unit**, **46/46 browser**, typecheck, production build (**997 KB**) и
  `git diff --check`. Manual playthrough, final balance/visual acceptance и narrow-viewport
  overflow recheck остаются открытыми.
- **2026-12-30 — hero progression/release:** добавлены явный выбор четырёх классов перед запуском,
  achievement-gated future subclass cards без выдуманных критериев, XP/уровни/автоматические tier и
  ручные стат-выборы, same-kit synchronization и real-switch reset, save/restore, release HP scaling,
  combat-enemy spawn budget и transition retention. Escape/resume сохраняет exact unsaved session;
  direct/debug starts не создают save, удаление save двойное подтверждение и не удаляет профиль достижений.
  Level-30 +1 tier/current-kit mesh помечен как предварительный прототип; реальные mechanics 64 subclass
  bindings и полный ascension design остаются незавершёнными. Проверки: **463/463 unit**, **42/42 browser**,
  typecheck, production build (**931 KB**) и `git diff --check`.
- **2026-12-30 — `core_all_64`:** добавлены структурные **16 kits / 64 unique subclass abilities**
  (1 persistent passive + 2 short automatic + 1 ultimate в каждом kit), отдельные 4 base attacks,
  hero actor/component state, validation, deterministic scheduler и class changes с сохранением
  passives/global skillset и JSON restore. Все subclass binding остаются `combat: false` metadata:
  реальные mechanics, баланс, acquisition/rewards, enemy AI и новые controls не реализованы.
  Добавлены focused roster/scheduler tests, включая deterministic targeting, cooldowns и corpse
  targeting. Typecheck, **451/451** unit tests и production build (**891 KB**) passed; browser smoke
  для этого engine-only increment не запускался.
- **2026-12-30:** добавлен seeded **ability generator** и разнообразный собственный roster из
  6 abilities с legacy-механиками из документов: `hook` (projectile + pull), `gravity_well`
  (caster-centred vortex + pull + chilled), `anchor_chains` (melee + immobilizing status),
  `iron_bastion` (passive defense), `windstep` (passive mobility), `void_pact` (passive offense).
  `validateAbilityRosterDiversity` отклоняет duplicate active `attackType` вместо генерации
  renamed copies. Authored blueprints expand into deterministic definitions with bounded rolls
  and authored prerequisites; existing balance values and automatic recipes не изменены.
  Optional ability `pull` и `areaOrigin: caster` используют существующий collision-safe pull
  runtime и v2 persistence. Остальные legacy-идеи не помечены как implemented без runtime.
  Generated definitions are registered for explicit acquisition/tests, but production rewards/
  economy remain unwired. Added `tests/unit/ability-generator.test.ts`.
  Typecheck, **440/440** unit tests, production build (**859 KB**) и **36/36** browser smoke
  checks passed; новых currencies, drops, room/boss rewards и controls не добавлено.
- **2026-12-30:** добавлен engine-only глобальный ability catalog и deterministic weighted
  offer pool (`abilityCatalog`, `generateAbilityOffers`): tags/family/tier/rarity/weight,
  logical slots, offer caps и prerequisites; default до 3 уникальных options с отдельным RNG.
  Catalog зарегистрирован в map/field definitions для существующих base skills; synergy-only
  результаты и production acquisition economy не изменены. Added `tests/unit/ability-pool.test.ts`.
  Typecheck, **430/430** unit tests, production build (**849 KB**) и **36/36** browser smoke
  checks passed; новые rewards, currencies, drops и controls не добавлены.
- **2026-12-30:** P1 balance/abuse review: добавлены authored `requiredLevels` для
  recursive skill recipes (`arc_surge`: ember_ward ≥2 + frost_bolt ≥1; `tempest_surge`:
  дополнительно frost_bolt ≥2), `burning maxStacks: 5` в map/field content и normalization
  старых saves. Boss/elite map/room controllers теперь используют те же phase/recovery/
  parallel-threat profiles, что retained arenas; content settings не перезаписываются
  stale v2 snapshot. Added `tests/unit/balance.test.ts` and updated skill regressions.
  Typecheck, **422/422** unit tests, production build (**846 KB**) и **36/36** browser
  smoke checks passed; numeric balance tuning and human manual playthrough remain open.
- **2026-12-30:** добавлены компактные 9×9 run rooms, противоположные стороны прибытия через
  двери, living-enemy гейтинг и save/load позиций; завершён deterministic combat/performance
  refactor без persistent player-actor/global pattern caches; overhead HP переведён на bar-only
  presentation. Обновлён актуальный статус и backlog. Typecheck, **417/417** unit tests,
  production build и **36/36** browser smoke checks passed; human manual playthrough remains open.
- **2026-12-30:** заменён authored test range на interactive 20×20 chunk map с 4×4
  independent cells per chunk (6,400 canonical cells). Added real timed chunk/cell
  raise/lower, cell pit/restore commands, keyboard/debug controls, loaded-chunk heightfield
  rendering, spatial segment lookup and v2 chunk-state persistence. Retained boss/elite
  arenas and canonical actor/combat pipelines are unchanged. Typecheck, **392/392** unit
  tests, production build and **25/25** browser smoke checks passed.
- **2026-12-30:** водяные ямы переведены на recessed 2.5D presentation: floor cutout,
  side walls, blue liquid surface and clipped grid instead of a black square and floating
  `water` label. Added view metadata plus floor-hole/grid and browser regressions; physics
  and respawn remain in `MapRuntime`. Typecheck, **384/384** unit tests, production build and
  **22/22** browser smoke checks passed.
- **2026-12-30:** завершён аудит optional explicit-map arguments: pure `resolveMove` now honors
  an explicitly supplied `MapRuntime` through a pure map resolver, while live `moveActor`
  remains authoritative and never falls back to a second world move. Added a dodge-ownership
  regression; no `World.map` or actor-component attachment was introduced.
- **2026-12-30:** завершён explicit-`MapRuntime` migration: legacy scene/`WorldSession`,
  chunk suspension and visual-only boss pits удалены; replacement map uses canonical
  map actors and direct boss/elite arenas. v2 snapshots preserve authored content, terrain,
  projectiles and active-arena state; v1 scene saves require an explicit reset. Added
  water/edge and narrow-floor respawn plus optional-map-boundary regressions; typecheck,
  **382/382** unit tests, production build and **21/21** browser smoke checks passed (browser libraries
  supplied through the sandbox workaround).
- **2026-12-30:** skill pads переключены на scene `enteredZoneIds`: acquisition happens
  only on real entry, including destination-scene entry, without periodic grants while
  standing or duplicate grants after JSON restore. Target-aware `statusActive` trigger
  coverage is included in the owned-skill regression suite.
- **2026-12-30:** добавлен bounded owned-skill vertical slice в `manual`: passive
  `ember_ward`, automatic projectile `frost_bolt`/`chilled`, recursive `arc_surge` и
  `tempest_surge`, acquisition pads, compact Skills HUD and JSON persistence. Projectile
  combat and compact four-line actor labels remain separate preserved work. This is a
  debug-pad test slice, not production acquisition economy or final projectile/AAA design.
  Automated checks are evidence, not a substitute for the remaining human playthrough.
- **2026-12-30:** подключены basic/full pattern AI к debug-only `manual` content;
  ordinary map placements удалены, добавлены scene-owned controllers, telegraphs/readout,
  AI persistence and live recursive `hook → cleave → quake` coverage in both unit live-scene
  integration and browser smoke. Inactive status/DoT lifecycle reconciles on the shared clock,
  including suspended actors.
- **2026-12-30:** создан единый живой статус и prioritized backlog; зафиксирована
  live/engine-матрица и правила Definition of Done.
- **2026-12-30:** отмечены реализованные boss recovery repositioning, visual-only pits
  и manual-only TTL deformation; их документация синхронизируется с текущим increment.
- **2026-12-30:** README очищен по отдельному запросу: жанр, управление и лицензия.
- **2026-12-30:** закрыт аудит статус-стеков, owner-scoped temporary walls, финальных
  ограничений коллизий/спatial hash, invalidation flow field и inactive summon TTL;
  добавлены positioned scene-return и suspended-summon regressions.
- **2026-12-30:** исправлен overlap cast у phase-less elite: nova не допускает новый
  parallel telegraph до recovery и ждёт уже живой background-каст; добавлены
  safe-refuge, deferred-cast и instant-death regressions.
  Browser smoke подтверждён на живых boss/elite сценах.
- **2026-12-30:** P0 integration audit: live/engine-матрица синхронизирована, а
  definition-owned assembly boundary добавлен в persistence regression.

## 10. Исторические источники

- `PolyDungeon_PLAN.md` — план, история milestones и исходная очередь идей.
- `PolyDungeon_ENGINE_HANDOFF.md` — техническая спецификация движка.
- `AI_REPORT.md` — исторический отчёт live session versus unit tests.
- `MANUAL_TEST_RANGE.md` — исторический pre-migration manual-range чек-лист; текущий
  ручной acceptance — раздел 7 выше.
- `uploads/PolyDungeon_REWRITE_BRIEF.md` — исходные архитектурные требования.

Для текущего статуса и приоритетов использовать только этот файл.
