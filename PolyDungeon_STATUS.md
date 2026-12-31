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
ENGINE_ONLY, пока они не подключены к контенту.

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
| Full boss/elite pattern AI | **LIVE** | `boss` и `elite`; controller, scoring, intents and authored single-step chains run in the field loop; recursive `next` remains ENGINE_ONLY |
| Simple pursuit | **LIVE** | ordinary scenes and manual placements; boss/elite movement is gated by fight/cast state |
| Basic AI profile | **ENGINE_ONLY** | engine and unit tests; no current ordinary-enemy controller on a map |
| Recursive `followUp.next` | **ENGINE_ONLY** | engine and unit tests; current field content uses single-step follow-ups |
| Deep AI / group coordination / adaptive AI | **PLANNED** | no implementation |
| Ground/fly locomotion component | **ENGINE_ONLY** | runtime exists; current scene content does not activate it |
| Primitive assemblies and procedural view poses | **LIVE** | presentation in trial/manual content; this is not skeleton AI |
| Canvas2D renderer | **ALTERNATE** | adapter exists; main runtime always uses Three.js |
| Session JSON persistence | **LIVE** | scenes, suspended actors, boss controller and simulation state; assembly serialization is a separate partial item |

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
- Q3 composite areas, Q5 lava, Q6 charge spikes/temp walls/knockback, Q7 modifiers,
  Q8 perfect dodge and Q10 elite content are implemented within their documented scope.

### Инфраструктура и визуал

- Multi-scene JSON persistence, chunk loading and suspended-actor restoration.
- Three.js runtime, primitive rendering, labels, HUD, debug menu and browser build.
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
- Scene-return auto-attack coverage repositions the player before checking the shared
  slash cooldown, so the test measures combat rather than authored spawn distance.

## 5. Приоритетный backlog

Приоритет задан по зависимости: сначала интеграция и фундамент, затем контент и только
после него более широкие системы.

### P0 — закрыть интеграционный долг, не открывать новую систему

1. **Синхронизировать статус с живыми сценами.** Подтвердить live/engine-матрицу,
   проверить последний follow-up в браузере и обновить этот документ вместе с изменением.
2. **Решить судьбу engine-only AI.** Подключить basic AI и recursive chains к живому
   контенту либо явно оставить их `ENGINE_ONLY`/`DEFERRED`; не называть их живым AI.
3. **Закрыть persistence/assembly gap.** Отдельно проверить serialization boundary
   primitive assemblies в Actor/world и сохранить уже работающие session snapshots.

### P1 — завершить боевой фундамент

1. **Ability variations/combinations** и balance/abuse checks — следующий слой после
   существующего ability runtime.
2. **Q8 stagger:** принять решение и либо реализовать автоматическое правило, либо
   зафиксировать `DEFERRED`; perfect dodge уже готов.
3. **Q9 LOS scope:** решить, оставить opt-in для `bolt_hit`/`hook_hit` или расширять
   правило на execution и остальные damage sources.
4. **Elite balance:** довести provisional content до согласованного игрового баланса.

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
- Manual `warden` demonstrates simple pursuit only; pattern AI belongs to `boss`/`elite`.
- Dodge works with keyboard and touch; attack remains automatic.
- Boss pits remain non-gameplay visuals.
- Manual deformation walls expire, reopen navigation and survive the documented save/portal path.

## 8. Текущая проверка

На момент обновления документа:

- `npm test` — **352/352** unit tests passed.
- `npm run typecheck` — passed.
- `npm run build` — passed.
- `npm run test:browser` — all browser smoke checks passed (Chromium libraries supplied
  through the sandbox `LD_LIBRARY_PATH` workaround).

Числа в старых документах являются историческими снимками, а не текущим контрактом.

## 9. Changelog

- **2026-12-30:** создан единый живой статус и prioritized backlog; зафиксирована
  live/engine-матрица и правила Definition of Done.
- **2026-12-30:** отмечены реализованные boss recovery repositioning, visual-only pits
  и manual-only TTL deformation; их документация синхронизируется с текущим increment.
- **2026-12-30:** README очищен по отдельному запросу: жанр, управление и лицензия.
- **2026-12-30:** закрыт аудит статус-стеков, owner-scoped temporary walls, финальных
  ограничений коллизий/спatial hash, invalidation flow field и inactive summon TTL;
  добавлены positioned scene-return и suspended-summon regressions.

## 10. Исторические источники

- `PolyDungeon_PLAN.md` — план, история milestones и исходная очередь идей.
- `PolyDungeon_ENGINE_HANDOFF.md` — техническая спецификация движка.
- `AI_REPORT.md` — исторический отчёт live session versus unit tests.
- `MANUAL_TEST_RANGE.md` — ручной чек-лист manual range.
- `uploads/PolyDungeon_REWRITE_BRIEF.md` — исходные архитектурные требования.

Для текущего статуса и приоритетов использовать только этот файл.
