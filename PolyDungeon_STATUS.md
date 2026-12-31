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
Например: full boss AI — LIVE в `boss`/`elite`; basic AI и recursive `followUp.next` —
LIVE только там, где они явно подключены: debug-only ordinary enemies и `warden` в `manual`.

### P1 контракт: пассивный skillset, прогрессия и синергии

Ниже зафиксирован контракт и фактический объём vertical slice. Это не утверждение о
финальном балансе, production acquisition economy или утверждённом AAA/projectile design:

- Все получаемые способности работают **пассивно, без кнопок, хоткеев и touch-ability controls**.
  Существующий `dodge` остаётся отдельным активным движением, а не способностью с кнопкой.
- Поддерживаются оба режима: постоянные пассивные эффекты и автоматические боевые
  срабатывания по игровым условиям/cooldown. Игрок не вызывает способности вручную.
- Повторное получение способности улучшает её **до явного капа**. Уровень/стаки, кап и
  эффект каждого уровня являются данными и сохраняются в сессии; бесконечного стакинга нет.
- Получение способностей может открывать authored синергии: две или более owned-способности
  объединяются в новый скилл, который сам может участвовать в последующих синергиях.
  Граф рецептов ограничен по глубине и количеству, детерминирован и не порождает все пары
  автоматически. Рекурсивный AI `followUp.next` — отдельная система, не синергии способностей.
- **Projectile core и типы атак, отличные от ближнего боя, — отдельный фундаментальный
  milestone.** Существующее `bolt_hit` — только damage-definition для boss pattern, не
  projectile simulation и не player ranged attack.

#### Фактический объём vertical slice

| Область | Текущее состояние |
|---|---|
| Ability/projectile runtime | **PARTIAL / LIVE в manual** — `attackType: projectile`, swept collision, obstacles, range/lifetime, explicit hit statuses и JSON state подключены к обычному ability pipeline; не финальный projectile design. |
| Player ranged fallback | **LIVE в manual** — если `slash` недоступен, `arc_bolt` выбирает ближайшую eligible цель. Это automatic combat, не отдельная player ability. |
| Owned skills | **LIVE (debug-only pads)** — `ember_ward` passive-only, `frost_bolt` automatic projectile с `chilled`, уровня/origin/depth/cooldowns сохраняются. Production drops, rewards и economy ещё отсутствуют. |
| Authored recursive synergies | **LIVE (debug-only pads)** — `ember_ward + frost_bolt → arc_surge`, затем `arc_surge + frost_bolt → tempest_surge`; исходные skills не потребляются. |
| Engine bounds | **LIVE** — max 12 owned skills, depth 3, 8 crafts, 4 automatic casts/step; caps и trigger cooldowns enforced. |

Следующий шаг — не новый engine, а согласованная production acquisition economy и balance review.
Не реализованный в этом increment: финальный AAA/projectile design, полная reward economy.

## 2. Продукт и архитектура

- Браузерная action/RPG: hub → локации и обычные враги → boss/elite арены.
- Целевой артефакт — автономный HTML для ПК и touch-устройств; native/APK вне скоупа.
- `engine/core`: definitions, validation, events и combat pipeline.
- `engine/sim`: deterministic simulation, movement, collision, statuses, AI и boss controller.
- `game/content`: data-driven scenes, actors, abilities and boss patterns.
- `game/world.ts` + `game/persistence.ts`: multi-scene session and JSON save/load.
- `game/render`: Three.js runtime; Canvas2D remains an alternate adapter.
- `tests/unit` и `tests/browser`: executable specification and live smoke coverage.

## 3. Интеграционная матрица

| Система | Уровень | Где реально используется / граница проверки |
|---|---|---|
| Full boss/elite pattern AI | **LIVE** | `boss` и `elite`; controller, scoring, intents and authored chains run in the field loop. The debug `warden` in `manual` also uses the full profile with the current phase pool |
| Simple pursuit | **LIVE** | ordinary scenes and debug-summoned actors; boss/elite movement is gated by fight/cast state. Ordinary map placements are intentionally empty |
| Basic AI profile | **LIVE (debug-only)** | `manual` debug-summoned dummy/legacy dummy/Sentinel/Biped/Quadruped/Flyer/Crawler; scene-owned basic controller, pattern allow-list, telegraphs and damage |
| Recursive `followUp.next` | **LIVE** | authored `hook → cleave → quake` content in the legacy field and debug `warden`; continuation is armed only after the preceding `viaChain` cast |
| Deep AI / group coordination / adaptive AI | **PLANNED** | no implementation |
| Ground/fly locomotion component | **ENGINE_ONLY** | runtime exists; current scene content does not activate it |
| Primitive assemblies and procedural view poses | **LIVE** | presentation in trial/manual content; this is not skeleton AI |
| Canvas2D renderer | **ALTERNATE** | adapter exists; main runtime always uses Three.js |
| Session JSON persistence | **LIVE** | scenes, suspended actors, scene-owned AI controllers, boss controller and simulation state; projectile/skillset state and compact view metadata are restored deterministically; primitive assemblies stay definition/view-only |
| Non-melee projectile combat | **PARTIAL / LIVE (manual)** | automatic `arc_bolt` fallback and authored frost/surge/tempest projectiles use swept hits, obstacles, lifetime/range and combat events; broader projectile design remains open |
| Passive owned skills | **PARTIAL / LIVE (manual debug pads)** | capped `ember_ward` and automatic `frost_bolt`; acquisition is test content, not a production reward system |
| Authored recursive skill synergies | **PARTIAL / LIVE (manual debug pads)** | bounded `arc_surge → tempest_surge` chain; inputs remain owned and per-session craft/depth/skill caps remain enforced |

## 4. Уже реализовано

### Ядро и боевая система

- Definitions/registries/validation, seeded RNG and deterministic fixed-step simulation.
- Combat events with `preview → apply`, damage/status execution paths and attribution.
- Status modifiers, DoT, cursed/blessed and explicit status removal.
- Movement, collision, spatial hash, navigation and opt-in line of sight.
- Multi-scene runtime, portals, zone effects, auto-attack, dodge and touch/keyboard input.

### Boss и контент

- Telegraph → active → recovery loop, safe/danger geometry, rotation and multi-stage patterns.
- Boss phases at 60% and 30% HP, deferred transitions, parallel attack slots and leash reset.
- Minions, hazards, deployables, hook/pull, arena modifiers and phase-3 lava.
- Phase-less elite arena using the existing controller and pattern catalog.
- Ordinary/debug pattern AI is connected to the `manual` range: debug buttons are the only
  source of ordinary enemy placements; each AI actor receives a scene-owned controller.
  Basic enemies use `cleave`/`quake`/`cross`; the full debug `warden` uses the authored
  recursive `hook → cleave → quake` chain. Telegraphs and the AI readout use the scene view.
- Q3 composite areas, Q5 lava, Q6 charge spikes/temp walls/knockback, Q7 modifiers,
  Q8 perfect dodge and Q10 elite content are implemented within their documented scope.

### Owned-skill vertical slice

- `ember_ward` — passive-only, level-capped outgoing-damage amplification (×1.10 / ×1.20 / ×1.35).
- `frost_bolt` — automatic non-melee projectile that applies `chilled`; upgrades use folded ability data rather than duplicated runtime rules.
- Explicit recipes: `ember_ward + frost_bolt → arc_surge`, then `arc_surge + frost_bolt → tempest_surge`. Inputs stay owned; results cannot be acquired directly.
- Skill-zone pads in `manual` acquire/reacquire skills only on a real zone entry. Standing still or loading while already inside does not grant another level; destination-scene entry and post-restore exit/re-entry are covered. Pads are debug-only test content, not player-facing buttons or a production loot/reward economy.
- Owned levels, origin/depth, folded passives/overrides, trigger/ability cooldowns and synergy crafts serialize through JSON save/load and scene suspension.
- Skill HUD rows are compact; automatic owned abilities require no input beyond normal movement/combat.

### Инфраструктура и визуал

- Multi-scene JSON persistence, chunk loading and suspended-actor restoration.
- Three.js runtime, primitive rendering, labels, HUD, debug menu and browser build.
- Perspective camera has a user distance slider (`0.35×–3.00×`, default `0.90×`) with reset; close zoom follows the player, while the existing scene/court framing remains the default and high-overview baseline.
- Large actor name/HP plates and health bars are not rendered over enemies, elites or bosses;
  compact four-line labels retain live id, HP, AI profile and base/skeleton without a rectangular background.
  HP remains textual in the HUD, while metadata remains available to view/debug adapters.
- Unit, typecheck, production build and browser smoke validation.

### Последний follow-up

- Boss recovery repositioning uses the existing movement/AI path; new cast starts wait
  for the recovery window while existing parallel casts finish.
- Boss-room pits are visual-only dark floor/depth layers; they do not alter collision,
  LOS, navigation or damage.
- Manual-only debug deformation creates temporary wall segments with a 1.8 second TTL,
  collision/navigation support, expiry invalidation and save/portal handling.
- Combat/status stacks now preserve explicit stack counts, caps and fresh expiry state;
  boss temporary walls are owner-scoped and removed only with their fight.
- Movement keeps final wall/bounds constraints without reintroducing actor overlap in
  tight corridors; the large-scene spatial hash follows sequential moves and membership.
- Temporary geometry invalidates cached flow fields immediately. Inactive scene summon
  TTLs expire on the shared clock, including chunk-suspended records and disarmed bosses.
- Inactive-scene status durations and due DoT ticks reconcile on that same shared clock,
  including chunk-suspended actors; movement and AI casting remain paused while inactive.
- Scene-return auto-attack coverage repositions the player before checking the shared
  slash cooldown, so the test measures combat rather than authored spawn distance.
- Phase-less elite execution nova now owns its cast slots until recovery: no new
  parallel telegraph can contaminate the spawned safe circle, and nova waits for an
  already-live parallel cast instead of overlapping it. The circle remains safe, while
  leaving it still triggers the intended execution. Legacy boss scheduling is unchanged.
- P0 persistence/assembly boundary is verified: Actor/world snapshots retain gameplay
  state and `defId`, not a duplicate assembly; a session round-trip restores HP and the
  primitive view parts from fresh definitions.

## 5. Приоритетный backlog

Приоритет задан по зависимости: сначала интеграция и фундамент, затем контент и только
после него более широкие системы.

### P0 — закрыть интеграционный долг, не открывать новую систему

1. **Синхронизировать статус с живыми сценами.** Live/engine-матрица обновлена;
   browser smoke прошёл на boss/elite, debug-only manual spawning, save/load и живой
   цепочке `hook → cleave → quake`. Unit live-scene integration также проверяет recursive
   continuation; ручное прохождение в живой игре остаётся отдельным acceptance-пунктом.
2. **Подключить engine-only AI.** Basic AI и recursive `followUp.next` теперь LIVE в
   debug-only `manual` content: обычные враги создаются только debug-кнопками, а `warden`
   использует full profile. Это не Deep AI и не skeleton AI.
3. **Закрыть persistence/assembly gap.** Assembly не дублируется в Actor JSON; view
   восстанавливается из fresh definitions. Scene-owned AI controllers, suspended actors and
   inactive status/DoT state are covered by session/chunk regressions.

### P1 — закрыть balance/economy, не расширять engine вслепую

1. **Production acquisition economy:** определить, как player получает skills вне manual
   debug pads; текущий vertical slice не означает готовую loot/reward систему.
2. **Balance/abuse review:** согласовать authored damage/status/modifier values, cooldowns,
   recursive recipe costs и engagement с существующими boss/elite fights. Engine limits уже enforced.
3. **Q8 stagger:** принять решение и либо реализовать автоматическое правило, либо
   зафиксировать `DEFERRED`; perfect dodge уже готов.
4. **Q9 LOS scope:** решить, оставить opt-in для `bolt_hit`/`hook_hit` или расширять
   правило на execution и остальные damage sources.
5. **Elite balance:** довести provisional content до согласованного игрового баланса.
6. **Projectile scope control:** текущий swept-projectile slice проверен; любой дальнейший
   visual/gameplay upgrade должен быть отдельно согласован, а не объявлен финальным design.

### P2 — контент и прогрессия

1. **Q4 bleeding:** движение в опасной зоне как источник стаков, без изменения generic
   status foundation без необходимости.
2. **Полный ростер и constructors врагов** как отдельный content layer.
3. **Q11 rogue-награды:** выбирать и реализовывать только после P1 и согласованного
   экономического/прогрессионного дизайна.

### P3 — отдельные будущие milestone

1. **Deep AI core:** open-ended planning, group coordination, adaptive behavior and
   explicit combat initiative/turn order.
2. **Skeleton AI, full rigs, external models и vertical flight.** Primitive presentation
   и locomotion foundation не заменяют эти milestone.
3. **Audio, PWA/offline, full mobile shell/settings/codex.**
4. Native/APK packaging остаётся вне скоупа.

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

## 7. Manual acceptance — минимальный набор

- Hub portals работают без instant-bounce; scene state survives save/load.
- Training/trial zones apply status/damage/safe effects through the combat pipeline.
- Boss arena arms, telegraphs, phases, summons and leash reset work in the live scene.
- Manual range starts empty of ordinary enemies; debug buttons summon basic-AI ordinary
  enemies and the full-AI `warden`. Verify `hook → cleave → quake` with a frozen target;
  boss/elite arenas retain their separate fight/leash rules.
- Dodge works with keyboard and touch; attack remains automatic.
- Boss pits remain non-gameplay visuals.
- Manual deformation walls expire, reopen navigation and survive the documented save/portal path.
- Manual skill pads: verify `ember_ward` passive levels, automatic `frost_bolt` hits/chill,
  both recursive crafts, cap/cooldown behavior and a compact Skills HUD; no ability buttons are added.
- Save/restart/load during active projectiles and owned-skill progression: levels, origin/depth,
  cooldowns, craft count and remaining projectile flight must continue correctly.

> **Status:** automated unit/browser coverage for the skill slice has passed, but a human
> manual playthrough is still required before marking this gameplay slice fully accepted.

## 8. Текущая проверка

На момент обновления документа:

- `npm test` — **388/388** unit tests passed, including projectile lifetime/timed-cast/status
  regressions, owned-skill progression/synergy validation, entry-only pad/scene-restore
  regressions and inactive status/DoT coverage.
- `npm run typecheck` — passed.
- `npm run build` — passed.
- `npm run test:browser` — all browser smoke checks passed (Chromium libraries supplied
  through the sandbox `LD_LIBRARY_PATH` workaround).

Числа в старых документах являются историческими снимками, а не текущим контрактом.

## 9. Changelog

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
- `MANUAL_TEST_RANGE.md` — ручной чек-лист manual range.
- `uploads/PolyDungeon_REWRITE_BRIEF.md` — исходные архитектурные требования.

Для текущего статуса и приоритетов использовать только этот файл.
