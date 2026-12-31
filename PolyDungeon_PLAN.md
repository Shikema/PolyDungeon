> **Исторический документ.** Актуальный статус, live/engine-матрица и приоритеты ведутся в [`PolyDungeon_STATUS.md`](PolyDungeon_STATUS.md). Чек-листы `[x]` ниже — журнал прошлых increment, а не текущий источник статуса.

# PolyDungeon — архитектура, этапы разработки и очередь идей

**Цель документа:** границы модулей, контракты ядра, порядок реализации и очередь идей.
Описание опирается на код в `engine/`, `game/`, `scripts/`, `tests/`.

**Стек:** TypeScript (strict, NodeNext), `node --test` через `tsx`, чистое ядро без DOM;
сборка в один автономный HTML через esbuild (`npm run build`). Единственная runtime-зависимость —
three.js (используется только в 3D-рендерере).

---

## Раздел 3 — дерево модулей (границы, не обязательство создать всё сразу)

```
engine/
  core/        чистые определения, валидация, математика, combat-события
  sim/         модели актёров, fixed-step цикл, движение, коллизии, статусы, AI
  adapters/    input, renderer, audio, persistence — ВНЕ чистого ядра
game/
  content/     DATA-driven враги, боссы, способности, предметы, награды
  ui/          HUD и меню — НИКОГДА источник боевых правил
tests/
  unit/        чистые тесты ядра, без браузера (node --test)
  integration/ симуляция + browser smoke-тесты
```

Контракты (жёсткие):
- **Definitions** содержат данные и кросс-ссылочную валидацию, НЕ живое состояние.
- **Models** содержат только игровое состояние; без canvas/DOM.
- `preview(event, world)` считает результат **без мутации**; `apply(result, world)` мутирует
  **через тот же путь результата**.
- Прямые хиты, DoT-тики, миньоны, деплои, хазарды, босс-атаки, контратаки в итоге идут
  по **одному combat-event пути**.
- Каждый результат урона хранит **attribution** для будущего DPS-адаптера.
- Презентация и input вызывают симуляцию; не реализуют свои боевые формулы.

---

## Раздел 2 — пересборка как независимых тестируемых частей

Ниже — 8 частей из §2 с файлами и контрактами.

### Часть 1. Definitions and registries  →  `engine/core/`
| файл | ответственность |
|---|---|
| `math.js` | векторы (add/sub/scale/len/normalize), clamp, lerp, AABB/круг-хелперы |
| `rng.js` | **детерминированный** seeded PRNG (mulberry32): `createRNG(seed)→{next,getState,setState}` |
| `types.js` | перечисления: `DamageType = physical|magical|holy|cursed|pure`; `Element` (отд. от типа); `StatusKind`; `ActorKind`; семантика `PhaseId` |
| `schema.js` | `validateShape(obj, shape)`, кросс-ссылочная валидация (id существует в реестре) |
| `registry.js` | `createRegistry()` с `register(id,def)`, `get(id)`, `has(id)`, проверка целостности ссылок |
| `events.js` | дискриминированный union `CombatEvent`: `damage | statusApply | dotTick | minionSpawn | deployablePlace | hazardArm | bossAttack | counterattack` + фабрики |
| `results.js` | `DamageResult`/`StatusResult`/… с полем `attribution{sourceId,abilityId,damageType,element,isExecution,tick}` и `appliedStatuses` |
| `combat.js` | `preview(event,world)→result` (чисто), `apply(result,world)` (мутация по пути результата), `resolveEvent(world,event)` оркестрация |

Ключевые сигнатуры:
```js
// rng.js — детерминизм обязателен (для replay/тестов)
createRNG(seed:number): { next():number /*[0,1)*/, getState():number, setState(s:number):void }

// events.js
DamageEvent(f): { kind:'damage', sourceId, targetId, damageType:DamageType,
                  element?:Element, amount:number, isExecution:boolean, abilityId?, tick? }

// combat.js — ядро контракта preview/apply
preview(event:CombatEvent, world:World): CombatResult   // без мутации world
apply(result:CombatResult, world:World): void            // мутация по пути результата
```

### Часть 2. Generic entity/actor models + optional components  →  `engine/sim/`
| файл | ответственность |
|---|---|
| `actor.js` | `createActor()` — чистое состояние: `id,kind,team,pos,vel,hp,maxHp,stats,facing,components{}`. Композиция через `attach(actor, component)` |
| `world.js` | `createWorld({seed})` — актёры, пространственный индекс, `tick`, `rng`-состояние; **сериализуем** для детерминированного replay |
| `components/` | опциональные: `statusComponent`, `aiComponent`, `minionComponent`, `deployableComponent`, `hazardComponent` — будущие модульные актёры/системы, НЕ поля-монолит |

Контракт: модель = только состояние, рендер/классы/экономика/босс-контент НЕ зашиты в ядро.
Генерик-актёр **может** иметь опциональные компоненты.

### Часть 3. Common combat-event pipeline  →  `engine/core/combat.js` + `events.js`/`results.js`
Единый путь для всех источников урона (см. сигнатуры выше). `attribution` обязательна у
каждого `DamageResult`. DoT/миньоны/деплои/хазарды/босс/контратака = те же события.

### Часть 4. Deterministic simulation loop, movement, collision, input
→ `engine/sim/` + `engine/adapters/input.js`
| файл | ответственность |
|---|---|
| `simulation.js` | `step(world, dtFixed, inputs)` — детерминированный fixed-step; `pause()`, `restart()`, очередь инпутов |
| `movement.js` | интеграция движения (fixed-step), разрешение коллизий |
| `collision.js` | пространственные запросы, hit-детекция (AABB/круг), проверка `safeSegment` vs `dangerArea` |
| `adapters/input.js` | сырой DOM/клавиатура/тач → `InputCommand[]`; **без боевых формул** |

```js
// simulation.js — детерминизм: одинаковый (world, dt, inputs) ⇒ одинаковый результат
step(world:World, dtFixed:number, inputs:InputCommand[]): void
```

### Часть 5. Status/effect systems  →  `engine/sim/status.js`
- `applyStatus(world, targetId, statusDef)`, `removeStatus`, `tickStatuses(world, dt)`.
- **Явное** применение статуса: метаданные элемента НЕ навешивают статус молча.
- Лимиты/капы — поля конфига (капы решаются позже; старые `5` — неактивное предложение).

### Часть 6. AI and boss state machines  →  `engine/sim/ai.js`, `boss.js`
- `ai.js`: интерфейс `AIController { decide(world, self): InputCommand|Action }` + простые стилинг/фоллоу.
- `boss.js`: **Soulslike** конечный автомат с явными `PhaseId` (нумерация с 1).
  Паттерн описывает: `telegraph → dangerArea → safeSegment → activeHit → recovery/opening`,
  плюс ограничения фазы. Гвард перехода: без пропуска/дублирования состояния атаки.

```js
// boss.js — явная идентичность фаз, нумерация с 1
type PhaseId = 'phase_1'|'phase_2'|'phase_3'  // явные id + индекс отдельно
BossStateMachine: { current:PhaseId, transitionTo(id), canTransition(from,to) }
```

### Часть 7. Rendering and DOM/input adapters  →  `engine/adapters/`
- `renderer.js`: читает `World`, рисует (canvas). **Без боевой логики**.
- `audio.js`, `persistence.js` (сериализация World для replay/тестов).

### Часть 8. Game content as data (только ПОСЛЕ контрактов ядра)  →  `game/content/`
`enemies.js`, `bosses/*.js`, `abilities.js`, `items.js`, `rewards.js` — **данные**, ссылающиеся
на системы ядра по id (pattern id, status id). Никакой логики. Добавляется слоями после
прохождения тестов ядра.

---

## Раздел 4 — рекомендованный порядок сборки (шаги как вехи)

1. **Каркас проекта** — `package.json`, `tsconfig.json`, установка зависимостей.
2. **Engine definitions + model interfaces** — `core/` (defs, rng, events, results, combat-контракты)
   + `sim/actor.js` + `world.js` с валидационными тестами.
3. **Pure combat pipeline** — `combat.js` (preview/apply/resolve) + unit-тесты.
4. **Simulation + adapters** — `simulation.js`, `movement`, `collision`, `adapters/input.js`,
   `renderer.js` (минимальный). Тесты pause/restart/fixed-step.
5. **Minimal vertical slice** — ТОЛЬКО после тестов ядра: 1 игрок + 1 враг + 1 читаемый
   босс-паттерн. Это проверка частей, не полная игра.
6. **Content layers инкрементально** — статусы → AI → миньоны/деплои/хазарды →
   босс-паттерны → UI/экономика/классы (классы отложены по §7).

Не реализуем в первом проходе: полный ростер, экономику, сабклассы, аскеншены, гибридные награды.

---

## Обязательные тесты (§6 — минимум по боссам, до «готово» контента)
- телеграфнутая смертельная атака **может** быть уклонена в safe-сегмент;
- нахождение в явно опасной зоне даёт **ожидаемый** результат, не случайный инстанкилл;
- recovery создаёт **рабочее окно** для контратаки;
- wrong-phase / escaped-zone контексты **не** триггерят execution;
- переход фазы **не** пропускает и **не** дублирует состояние атаки.

Регресс-области из §8, переносимые в новые тесты: двойной скейлинг, armor/defense/DoT,
капы статусов, поведение миньонов/тотемов, DPS-атрибуция, execution-контекст, переходы фаз босса.

---

## Статус выполнения (обновлено 2026-12-30)

- [x] **Multi-scene engine + карта (2026-12-30):** активная карта содержит
  `hub` + `training` + `trial` + `manual` + `boss` + `elite`. `engine/core/scene.ts` содержит data contracts,
  включая visual labels, и валидацию; `engine/sim/scene.ts` — детерминированный scene runtime
  (enter/exit зон, порталы, защита от instant-bounce), `engine/sim/scene-effects.ts` — эффекты
  зон через combat pipeline, `game/world.ts` — World каждой сцены и перенос игрока,
  `game/content/scenes.ts` — контент. В hub пять порталов; центральный ведёт в отдельную
  `boss`-сцену, где `createBossArena` подключает старый `FieldSession` с phases, summons,
  telegraphs и leash. Отдельный `elite` портал использует phase-less elite controller.
  Подписи локаций/порталов рендерятся в Canvas2D и Three.js.
  Добавлены status/DoT-зоны и safe-vs-damage trial. Текущие проверки: **363/363 unit tests**,
  все browser smoke проверки, сборка — один самодостаточный HTML `release/polydungeon.html`.
  **Chunk loading и сохранение сессий реализованы:** `engine/sim/chunks.ts` описывает сетку,
  `game/world.ts` выгружает/загружает актёров вокруг игрока, а `game/persistence.ts` сохраняет
  все сцены, suspended-актёров, scene-owned AI controllers, RNG, zone timers и legacy boss
  controller. Inactive status/DoT lifecycle reconciles on the shared clock. Экономика/лут
  остаются будущей работой.
  Числа в старых записях шагов ниже — исторические замеры на момент тех шагов; актуальная
  проверка относится к этому increment.
- [x] **Bounded AI v2 increment — explicit multi-step chains (2026-12-30):** `AiFollowUp` теперь
  поддерживает optional recursive `next`. `PendingFollowUp.next` хранит continuation, но не
  активирует его заранее: после consumption текущего `viaChain`-шага контроллер передаёт его
  в `rememberCast` как `opts.chain`, и только тогда следующий шаг получает fresh
  `armedAtCast`/TTL. Старый одиночный `followUp` формат и поведение сохранены; explicit `next`
  имеет приоритет над собственным `followUp` паттерна для этого шага. Валидация проверяет все
  уровни `next` и их cross-references. Цепочка подключена к live field/debug `warden` content:
  `hook → cleave → quake`; basic AI живёт в debug-only manual content, а ordinary map placements
  пусты. Это bounded tactical-chain upgrade, а не group coordination, adaptive behavior или
  завершённый Deep AI core.
- [x] **Always 3D runtime (2026-12-30):** `game/main.ts` всегда создаёт
  `createRenderer3D(canvas)`, включая телефоны и touch-устройства. Touch-стик и DODGE
  остаются независимыми от рендера. Автоматический выбор Canvas2D по touch и fallback
  при ошибке WebGL отключены: ошибка инициализации показывается через startup banner.
  `renderer2d.ts` сохранён как отдельный unit-tested адаптер, но не используется runtime;
  browser smoke проверяет WebGL2 в touch-сценарии.
- [x] **Playground readability pass (2026-12-30):** scene view now supplies explicit camera
  framing for hub/training/trial and frames the dormant boss court together with its entrance.
  Retained suspended actors are visible in the view without becoming simulation-active;
  portal/info labels are decluttered. The original readability pass used the readable top-down
  Canvas2D adapter on touch devices; the current runtime always uses Three.js (see the always-3D
  increment above). No future game scene or combat rules were added.
- [x] **Shared-clock inactive status lifecycle (2026-12-30):** inactive scene status
  durations and due DoT ticks advance with the session clock for live and chunk-suspended
  actors. Inactive movement and AI casting remain paused; active-scene status advancement is
  not duplicated. Covered by live and suspended-actor regressions.
- [x] **Portrait camera fix (2026-12-30):** the 3D renderer uses whole-scene/court
  `focusRect` framing on landscape, but follows the player on portrait instead of
  shrinking the player to fit a wide rectangle. Portrait zoom is capped to prevent
  runaway camera distance/far-plane clipping; Canvas2D and touch controls are unchanged.
- [x] **Playground accents (2026-12-30):** both renderers now have a subtle 4-unit floor grid
  and restrained neutral target rings for live targets. Player, hazards and deployables are excluded;
  the accents are presentation-only and do not change combat or scene rules.
- [x] **Enemy status plates (2026-12-30):** living dummies, guards and the boss have presentation-only
  nameplates and HP bars in both renderers. `ViewActor` carries optional display name/HP metadata;
  players and summons keep their existing presentation. No combat rules, simulation/AI or future-scene
  content changed.
- [x] **Шаг 1 — каркас проекта** — `package.json`, `tsconfig.json`, зависимости.
- [x] **Шаг 2 — Engine definitions + model interfaces + validation-тесты** — ВЫПОЛНЕНО:
  - `engine/core/`: `types.ts`, `math.ts`, `rng.ts`, `schema.ts`, `registry.ts`, `config.ts`
    (INACTIVE_PROPOSAL), `events.ts`, `results.ts`, `definitions.ts`, `combat-contracts.ts`, `index.ts`.
  - `engine/sim/`: `actor.ts` (state-only + optional components), `world.ts` (serializable, seeded RNG), `index.ts`.
  - `tests/unit/core-foundation.test.ts` (14 тестов), `tests/unit/definitions.test.ts` (11 тестов):
    **25/25 pass**, `tsc --noEmit` чисто. Запуск: `npm test` (Node 20 + tsx, без DOM).
  - Контракты `PreviewFn` / `ApplyFn` / `ResolveEventFn` объявлены, реализация — Шаг 3.
- [x] **Шаг 3 — Pure combat pipeline** — ВЫПОЛНЕНО:
  - `engine/core/combat.ts`: `preview` (чисто, без мутации), `apply` (мутация только по результату),
    `resolveEvent` = preview+apply, `createCombatPipeline(deps)`; DoT-тики: `collectDotTicks` →
    те же `dotTick`-события → `commitStatusTimers`.
  - Execution вынесен в ОТДЕЛЬНЫЙ вид события `execute` (не свойство damage-события): только boss-AoE,
    только `inDangerZone`, только matching explicit phase + pattern.execution=true; иначе rejected с причиной.
  - Pure damage: bonus-vs-immune по `baseType` матчапу (`1.5x` — механизм из INACTIVE_PROPOSAL),
    обычный immunity блокирует; single-target, без map-clearing, без mitigation.
  - `tests/unit/combat.test.ts` (30 тестов): **55/55 pass**, `tsc --noEmit` чисто.
- [x] **Шаг 4 — Simulation + adapters** — sim-часть ВЫПОЛНЕНА (рендер-адаптер ждёт выбора 3D-бэкенда):
  - `engine/sim/simulation.ts`: fixed-step 60Hz (`FIXED_STEP_MS=1000/60`), `stepFixed`, `advance`
    (accumulator с клэмпом против spiral-of-death), `pause/resume`, `enqueueCommands`
    (persistent movement intent + discrete actions), `stepWithInputs`; порядок шага детерминирован:
    время → движение → статусы/DoT через боевой pipeline → due ability casts → действия → tick.
  - `engine/sim/collision.ts`: circle separation (`resolveMove` — чистая, 3 итерации релаксации),
    clamp к арене (`World.bounds`, radius-aware), spatial hash grid (`buildGrid`, `queryCircle`).
  - `engine/sim/input.ts`: `InputCommand` (чистый контракт), `commandFromKeys`, `normalizeCommand`.
  - `engine/adapters/input-keyboard.ts`: DOM-адаптер (клавиатура → InputCommand), без боевых формул,
    attach/detach через инжектируемый target (тестируется без DOM).
  - `tests/unit/simulation.test.ts` (21 тест): детерминизм byte-for-byte, replay после
    десериализации, pause/resume/restart, accumulator (exact/odd cadence/clamp), движение+диагональ,
    границы, коллизии, spatial hash, клавиатура, DoT через sim. **76/76 pass**, tsc чисто.
  - **Рендер 3D** (арена top-down): в типичной сцене сотни, в пике несколько тысяч моделей;
    цель 60 fps на телефоне.
  - [ ] Рендер-адаптер 3D — после выбора бэкенда (кандидаты: three.js + InstancedMesh;
    Babylon.js; свой WebGL2 instanced на glTF-мешах).
- [x] **Шаг 5 — Minimal vertical slice + 3D-рендер кубами** — ВЫПОЛНЕНО:
  - `engine/sim/boss.ts`: Soulslike FSM (telegraph → active/detonation → recovery/punish → idle),
    явные PhaseId, `requestPhaseTransition` (только следующая фаза; deferred при активной атаке;
    дубль/пропуск отклоняются), hp-триггеры фаз, детонация через ЕДИНЫЙ путь событий
    (damage | execute), safe-сегменты через `ZoneShape.offset`.
  - `tests/unit/boss.test.ts` (12 тестов) — обязательный минимум §6: escape в safe-зону,
    staying-в-зоне → intended результат, recovery = punish window, wrong-phase/escaped-zone
    не триггерят execution, переход фазы не пропускает/не дублирует состояние атаки.
  - `game/content/slice.ts` — данные среза (slam, nova с safe-карманом, execution; 50% hp → phase_2).
  - `game/slice.ts` — композиция среза (без DOM): player+boss+pipe+sim+ctl, `stepSlice`, `playerSlash`.
  - `tests/unit/slice.test.ts` (7 тестов): полный игровой цикл (побег в safe-карман → выживание;
    стояние в зоне → execution; slash в melee; phase_2 на 50% deferred; victory/death флаги).
  - `game/render/renderer3d.ts` — three.js (WebGL2) адаптер: InstancedMesh КУБОВ (player синий,
    boss фиолетовый/зелёный в recovery/красный в active), зоны danger/safe, куб-надгробие.
    Вместо моделей используются цветные кубы (InstancedMesh).
  - `game/main.ts` + `game/index.html` — браузерная точка входа (клавиатура, HUD, restart R).
  - Сборка: `npm run build` → `dist/polydungeon.html` (single-file, 567 KB, self-contained).
    `npm run serve` → локальный сервер. **94/94 тестов, tsc чисто.**
- [x] **Фикс браузерного запуска (2026-12-30):**
  - причина «пустого» превью: баг в `scripts/build-single.mjs` — `String.replace` со строкой-заменой
    интерпретировал `$&`/`$'` в минифицированном three.js и вставлял HTML внутрь скрипта;
    исправлено на функцию-замену; сборка → `release/polydungeon.html`, копия `polydungeon_slice.html`.
  - добавлена видимая диагностика ошибок (баннер #err + перехват error/unhandledrejection);
  - в исходном fix был добавлен Canvas2D-фолбэк (`game/render/renderer2d.ts`); текущий runtime
    всегда использует 3D, поэтому этот адаптер больше не вызывается автоматически;
  - тач-управление: виртуальный стик (левая часть экрана) + кнопка ⚔ — `engine/adapters/input-touch.ts`;
  - §8-требование «browser smoke tests»: `tests/browser/smoke.mjs` (`npm run test:browser`,
    headless Chromium через playwright: ошибки/канвас/HUD/тач-кнопка). Всё зелёное.
- [x] **Правки игрового среза (2026-12-30):**
  - **Атака автоматическая** (без кнопки): `autoAttack` в `game/slice.ts` — слэш сам бьёт по кулдауну
    350 мс, когда игрок в melee-радиусе (1.7 + r_player 0.5 + r_boss 1.3 = 3.5). Игрок только ходит.
  - **Тач = только ходьба**: виртуальный стик слева; кнопка ⚔ удалена; рестарт — тап по оверлею/R.
  - **Enrage-нова** покрывает большую часть карты: danger aabb 17.2×11.2 при достижимой зоне центров
    игрока 17×11 (|x|≤8.5, |y|≤5.5) → спасение ТОЛЬКО в зелёной полосе справа
    (safe aabb 3×11.4, offset x=7.2 → x∈[5.7,8.7]); телеграф 3000 мс. Тест покрытия: >80% карты.
  - Slam стал кругом r=3.6 вокруг босса (накрывает melee-кольцо — из-под удара надо выйти).
  - Тесты: 98/98 unit (+4 новых: покрытие enrage, геометрия полосы, авто-атака/кулдаун, loop-победа),
    `npm run test:browser` — 8 проверок зелёные. Собрано: release/polydungeon.html + копия в корне.
- [x] **Зоны круговой формы (2026-12-30):**
  - nova (enrage): danger = круг R=8.4 вокруг босса (~85% достижимой арены), safe = КРУГ R=1.9
    с центром (6.3, 0) — зелёный остров ЦЕЛИКОМ внутри красного круга (тест это проверяет).
  - slam: круг R=3.6 вокруг босса.
  - **Растущий круг опасности**: во время телеграфа красный круг растёт пропорционально прогрессу
    (stageElapsedMs/telegraphMs) и достигает полного размера ровно в момент детонации; зелёный
    safe-круг статичен (слабый «вдох» для читаемости). В active — яркая вспышка. Реализовано в
    обоих рендерах (three.js и Canvas2D).
  - Тесты: 98/98 (обновлены: покрытие круга >80%, safe-круг внутри danger-круга, оба паттерна — circle).
- [x] **Шаг 6.1 — слой статусов** ВЫПОЛНЕНО (2026-12-30):
  - `StatusDef.modifiers {speedMult, damageTakenMult, damageDealtMult}` + валидация;
  - `engine/core/status.ts`: `effectiveModifiers(actor)` — чистый расчёт по активным статусам
    (стаки НЕ множат модификаторы; разные статусы перемножаются);
  - `statusRemove` — отдельное событие/результат (явное снятие, cleanse);
  - `previewDamage`: модификаторы (dealt×taken) для обычного урона; pure — исключён;
    immunity по-прежнему сильнее; `dealt` теперь учитывает `requested` после модификаторов;
  - `simulation.ts`: `speedMult` применяется при движении (0 = стан);
  - DoT: `amount × stacks`; кап стаков — только из def (предложенные 5 не применяются);
  - тесты: `tests/unit/status.test.ts` (10 тестов): apply/remove, slow/stun, комбинация
    модификаторов, vulnerability/weakness, dotTick/counterattack пути, pure-исключение,
    DoT×стаки, expiry, сериализация, чистый collect. **108/108 pass**, tsc чисто,
    browser smoke зелёный.
- [x] **Тестовая арена (sandbox) + развязка рендера (2026-12-30):**
  - `game/content/sandbox.ts` — данные большой тестовой арены 28×16: зоны chill (slow), burn (DoT),
    манекены (3 шт., HP 60), ideas-зона (свободная), тренировочный босс с lab-паттернами
    (lab_nova с safe-кругом, lab_slam).
  - `game/sandbox.ts` — сессия песочницы: зоны накладывают статусы через ТОТ ЖЕ pipeline
    (statusApply), авто-атака бьёт ближайшую цель в радиусе, тренер крутит lab-паттерны;
    `sandboxView()` — view-модель.
  - `game/slice-view.ts` — view-модель боевого среза; рендереры (`renderer3d.ts`, `renderer2d.ts`)
    теперь map-agnostic: потребляют только `ViewState` (акторы/зоны/HUD), не знают о картах.
  - `game/main.ts`: режимы `?mode=sandbox` (по умолчанию — боевой срез); HUD строится из ViewState;
    камера 3D подстраивается под размер арены (`fitCamera`).
  - `tests/unit/sandbox.test.ts` (10 тестов): зоны→статусы→истечение, burn-DoT, авто-атака манекена,
    safe-круг lab_nova, детерминизм, view-модель. **117/117 pass**; browser smoke расширен
    (sandbox-режим) — зелёный.
  - Боевой срез (арена босса) остаётся «билд-картой»; переделка в арену с монстрами — отдельный
    контент-шаг.
- [x] **Дебаг-меню + тестовая арена 100×100 (2026-12-30):**
  - `game/debug-menu.ts` — оверлей `⚙ DEBUG` (клавиша ` или F3): смена карты (Boss arena / Sandbox),
    Restart, Pause/Resume (P), скорость симуляции 1×/2×/4×/8×, телепорты (Main square, Chill, Burn,
    Dummies, Trainer lab, Ideas A/B, Far corner), тестовые действия (Apply chilled/burning, Damage self,
    Kill self, Kill targets). Меню не содержит боевых формул — вызывает публичные API сессий.
  - `game/content/sandbox.ts` — арена **100×100**: Main square (18×12), Chill field (26×18),
    Burn field (26×18), Dummies range (24×12; 6 манекенов), Ideas A/B (24×18), лаба тренера (32,0).
  - Камера: арены ≤24×16 вписываются в экран целиком; большие карты — **follow-камера**
    (читаемый зум, центр на игроке) в 3D и Canvas2D; `ViewState.focus` добавлен.
  - `game/main.ts`: смена карты через меню синхронизирует URL (?mode=sandbox); пауза и скорость — в цикле.
  - Тесты: 117/117 (sandbox-тесты обновлены под раскладку 100×100); browser smoke +6 проверок
    (меню открывается, смена карты, URL, телепорт в chill → статус, зона в HUD, пауза останавливает
    время) — все зелёные.
- [x] **Раунд 2026-12-30 (вечер): формы зон, стековые статусы, баг «всё исчезает», босс на основной карте:**
  - **Фигуры телеграфов (MMO-секции).** `ZoneShape` расширен: `circle | aabb | cone | ring | line`
    + `rotationDeg`; валидация в `definitions.ts`; `pointInZone` считает все фигуры, поворот идёт
    ВОКРУГ ОРИДЖИНА (offset в локальной системе атаки → наведённая полоса остаётся привязана к боссу).
    `BossPatternDef.aimAtPlayer` — паттерн целится в игрока в момент старта телеграфа (`aimDeg` в
    `BossAttackState`, применяется в детонации `isInDanger`). Паттерны двора: slam (круг), cleave
    (конус 90°, R6.5, aim), charge (капсула 12×2.6, aim), quake (кольцо 3.2–7.2), bolt (прямоугольник
    12×3 со смещением +6, aim), nova (enrage R13.5 + safe-круг). Рендереры рисуют все фигуры:
    3D — пул произвольных фигур (геометрия кэшируется по ключу, поворот, рост телеграфа `scale`),
    2D — Canvas2D те же фигуры (evenodd-кольцо, капсула, сектор).
  - **Статусы по стекам (переопределяет «стеки не множат модификаторы»).** `StatusDef.perStack` —
    slow масштабируется линейно: `1 + (v−1)·stacks` (0.85 → 0.85 / 0.70 / 0.55 …), зажат в ≥0;
    `stunAtStacks + freezeStatusId` — при достижении N стеков накопление СЪЕДАЕТСЯ (stacks → 0) и
    применяется статус заморозки (full stun, speedMult 0) через тот же `statusApply`-результат
    (`StatusResult.freeze`). Валидация: `stunAtStacks ⇔ freezeStatusId`, ссылка на freeze-статус
    проверяется в `validateReferences`. Контент: chilled (perStack 0.85, stunAtStacks 5 →
    frozen 1200 мс), frozen (stun), burning (DoT).
  - **Баг «если отойти от 0.0 всё исчезает» — НАЙДЕНА ПРИЧИНА.** У `InstancedMesh` акторов three.js
    кэширует bounding sphere после первого кадра (инстанс-матрицы не входят в matrixWorld), и при
    уходе камеры далеко от (0,0) весь меш акторов отсекался frustum-culling'ом — на скриншоте у
    (−49.5, −7.6) куб игрока не рисовался. Исправлено: `frustumCulled = false` у меша акторов
    (и при росте пула); под ареной — тёмная подложка 800×800, чтобы у края карты не было пустоты.
    Регрессия в browser smoke: телепорт в Far corner → синие пиксели игрока считаются со скриншота.
  - **Босс-двор на ОСНОВНОЙ карте + триггер.** Единая карта: поле 100×100 (`field.ts`) с тестовыми
    зонами И двором босса 26×18 в (32,0): стены — `World.obstacles` (новое в движке: блокирующие
    прямоугольники, `resolveMove` выталкивает круг, сериализуются), дверь в западной стене. Игрок
    входит в двор → `fight.armed = true` → босс просыпается и начинает паттерны; вышел (босс жив) →
    leash: `resetBossFight` (полное HP, phase_1, атака снята) и сон. Спящего босса авто-атака не
    бьёт. Подсказки — `BossPatternDef.hint` (данные), показываются ТОЛЬКО пока этот паттерн
    телеграфит (+ «PUNISH WINDOW» в recovery); вдали от боя — пусто. Убраны старые карты slice/
    sandbox, единый `ViewState` (`game/view-state.ts`), `view.focusRect` — пока бой активен, камера
    вписывает весь двор на landscape (виден зелёный safe-круг enrage), на portrait и вне боя —
    follow-камера.
  - Тесты: **119/119** (`tests/unit/field.test.ts` — 19: триггер/leash, подсказки только в телеграфе,
    стены/дверь, фигуры и прицеливание, покрытие enrage >90%, execution, полный цикл победы,
    phase_2, детерминизм; `status.test.ts` +3: пропорциональный slow, заморозка на пороге, валидация),
    browser smoke переписан (16 проверок: dormant-босс, нет подсказок вдали, рендер в дальнем углу,
    вход в двор → engaged, телеграф-подсказка, пауза, 5 стаков → frozen). `tsc` чисто.
    Сборка: release/polydungeon.html 600 KB (+ копии в корне и dist/).
  - Взаимное снятие холода и огня не реализовано: статусы снимаются по правилам истечения и cleanse.
- [x] **Раунд 2026-12-30 (ночь): MMO-заполнение зон + трёхволновый slam:**
  - **MMO-стиль телеграфа.** С первого кадра каста виден КОНТУР зоны на полный размер
    (+ слабая заливка 0.08), а яркая заливка («ядро») РАСТЁТ с прогрессом каста и достигает
    полного размера ровно в детонации (3D: два пула зон, флаг `ViewZone.outline`; 2D — то же).
    Для кольца заливка растёт РАДИАЛЬНО (безопасная дыра фиксирована, полоса растёт от
    innerRadius к outerRadius); для конуса/капсулы/прямоугольника — масштаб от оригинала.
    `MeshBasicMaterial` фигур — `DoubleSide` (кастомные триангуляции имели смешанный winding —
    backface-отсечение съедало заливку). Кэш геометрий фигур ограничен (96 записей) —
    динамические кольца не текут.
  - **Многостадийные паттерны (движок).** `BossPatternDef.stages?: BossPatternStage[]` —
    упорядоченные биты `telegraph → active`, у каждого своя геометрия/safe/ability/execution/hint;
    `telegraphMs/activeMs/dangerArea/safeSegments/execution/abilityId` на верхнем уровне становятся
    опциональными (для одностадийных — обязательны, валидируется). `BossAttackState.stageIndex`,
    `patternBeats(pattern)`, `isInDanger(..., aimDeg, beatIndex)`, детонация per-beat, recovery —
    один раз после последнего бита. Валидация стадий + ссылки ability по всем битам.
  - **Slam = 3 волны** (концентрические круги вокруг босса): inner R3.6 (900 мс, 12 dmg) →
    middle R6.8 (1000 мс, 16) → outer R10.0 (1100 мс, 20; контур выходит за стены — спасение в
    углах двора). Подсказки по волнам: «inner circle» → «middle circle» → «outer circle».
    Ability: slam_hit / slam_mid_hit / slam_far_hit. Recovery 1600 мс — окно наказания.
  - Тесты: **123/123** (+4: 3 бита slam в порядке с отдельными детонациями; урон бита 0 = 12;
    вид — контур полного размера сразу + растущее ядро; валидация стадий и ссылок). Browser smoke:
    первая подсказка — SLAM-волна (17 проверок) — зелёный. tsc чисто. Сборка 603 KB.
- [x] **Slam (2026-12-30): «танец зон» вокруг босса.** Три волны чередуют опасные и безопасные
  области, заставляя то отойти, то подойти; красная и зелёная зоны видны одновременно и меняются
  между волнами:
  - волна 1 — красный КРУГ r4.2 у босса + зелёное кольцо 4.2..15 (отойди, 14.5% площади красное);
  - волна 2 — красное КОЛЬЦО 8.5..15 + зелёный круг r8.5 (подойди, 41.9% красное);
  - волна 3 — красная СРЕДНЯЯ ПОЛОСА 4.2..8.5 + зелёное в центре (r4.2) и снаружи (>8.5)
    (обними босса или беги далеко, 43.7% красное).
  Обе краски видны одновременно на каждом этапе; одна и та же точка меняет статус между волнами
  (тест: notEqual isInDanger close на волне 1 vs 2). Подсказки: «red is CLOSE: step out!» →
  «red is FAR: come close!» → «red band: hug the boss or run far!». Слои в рендерерах:
  статические поля → danger-контур → danger-заливка → safe (зелёное всегда поверх красного);
  пулы 3D подняты (12 кругов, 16 фигур). Тесты 123/123 (новые: танец 3 волн + порядок волн с
  отдельными детонациями; обновлены view-тест и полный цикл через stageIndex), tsc чисто,
  browser smoke 17 зелёный. Сборка 603 KB.
- [x] **Крестовой паттерн X / + (2026-12-30).**
  - Движок: новая фигура `ZoneShape` — `cross` (две перпендикулярные полосы через центр: bar1
    вдоль +x, bar2 вдоль +y, длина `length`, толщина `width`); `rotationDeg: 0` = «+», `45` = «X»;
    валидация (length/width > 0), `pointInZone` для cross, геометрия в обоих рендерах (3D: две
    quad-полосы + 12-гранный контур; 2D: два прямоугольника + контур).
  - Контент: паттерн `cross` — 4 бита «+ → X → + → X» (по 700 мс телеграф, 130 active, 14 dmg
    `cross_hit`), полосы 22×2.6; подсказки «CROSS + — dodge to a diagonal corner!» / «CROSS X —
    dodge along the axes!». Паттерн — чистые данные (`BossPatternDef`), не завязан на босса: тот же
    паттерн можно отдать элитному мобу (контроллер уже принимает любой `defs`).
  - Тесты: **127/127** (+4: геометрия cross: полосы/диагонали, «+» vs «X»; чередование битов
    [0,45,0,45]; ось/диагональ на битах + и X через isInDanger; валидация length/width).
    Обновлены тесты enrage/полного цикла (игрок в скрипте лечится, чтобы ранние паттерны не
    убивали его до новы). tsc чисто, browser smoke 17 зелёный. Сборка 605 KB.
- [x] **Вращающиеся зоны: полоса и крест CW/CCW (2026-12-30).**
  - Движок: фигура `bar` (одна полоса через центр, length × width); `ZoneShape.spinDegPerSec` —
    угловая скорость, применяется во время телеграфа: `rotation = rotationDeg + spin×t` (плюс
    прицел); положительное = по часовой в экранных координатах. `zoneRotationAt(zone, elapsedMs,
    aimDeg)`; `isInDanger(..., beatElapsedMs)` — детонация бьёт там, где зона ОКАЗАЛАСЬ к концу
    телеграфа (бит проверяется на `beat.telegraphMs`). Валидация spin (finite) и bar (length/width).
  - Контент: 4 паттерна — `spin_bar_cw` (+120°/с), `spin_bar_ccw` (−120°/с), `spin_cross_cw`
    (+60°/с), `spin_cross_ccw` (−60°/с); 1.5–1.6 с телеграф, 14 dmg cross_hit, полосы 22×2.6.
    Урон — если стоять внутри зоны в момент детонации. Подсказки: «SPIN BAR (CW/CCW) — stay out
    of the strip!» / «SPIN CROSS (CW/CCW) — watch the sweeping gaps!».
  - Вид: `field-view` передаёт рендереру УЖЕ вращённый угол (elapsedMs), MMO-контур+растущая
    заливка сохраняются; рендереры рисуют `bar` (3D: quad + контур; 2D: fillRect + strokeRect).
  - Тесты: **133/133** (+6: геометрия bar и поворот; zoneRotationAt CW/CCW; куда бьёт полоса на
    середине/четверти телеграфа (CW vs CCW зеркальны); end-to-end урон от spin-паттерна = 14;
    вращение в view совпадает с движком; валидация). tsc чисто, browser smoke 17 зелёный.
    Визуально проверено: полоса CW крутится (диагональ → вертикаль), крест CCW крутится.
    Сборка 607 KB.
- [x] **Спин-зоны: заряд → вращение с постоянным уроном; енрейдж: случайная безопасная зона (2026-12-30).**
  Вращающиеся зоны — постоянно действующие урон-зоны: фаза заряда (неподвижно), затем
  вращение вокруг босса с тиками урона по актёрам внутри зоны.
  - Движок: `BossPatternStage/Def.damageTickMs` (тик урона в active-окне: `tickDamage`,
    `ticksDone` в состоянии), `spinDuring: 'telegraph' | 'active'` (`beatSpinElapsed`; charge-spin —
    как раньше, active-spin — заряд стоит, затем живое вращение в active), `safeSpawn` —
    случайный безопасный круг: спавн при входе в бит (первый тик телеграфа) через seeded RNG
    мира в ПЕРЕСЕЧЕНИИ радиуса атаки вокруг босса и полосы [minDist..maxDist] вокруг игрока +
    bounds двора; `resolveSafeSpawn()`, `BossAttackState.spawnedSafe`; `isInDanger(...,
    extraSafe)` — заспавненный круг безопасен (без aim-поворота). Валидация новых полей.
  - Контент: spin_bar_cw/ccw и spin_cross_cw/ccw → telegraph 1200–1300 (заряд, стоит),
    active 2400–2600 (вращение), damageTickMs 400, способность `spin_tick` (6); подсказки
    «it charges, then sweeps!» (видны и в active). nova: убран фиксированный SAFE_CIRCLE →
    safeSpawn { radius 2.0, minDist 2.6, maxDist 4.4, bounds двор−1.2 }. SAFE_CIRCLE_POS удалён,
    debug-телепорт «Safe circle» → «Court corner».
  - Вид: вращение в active живое (beatSpinElapsed), spawn-круг рисуется зелёным с первого кадра;
    подсказка тикающих зон видна и в active.
  - Тесты: **136/136** (переписаны 4 старых + новые: safeSpawn-интерсекция/разброс/детерминизм,
    выживание в заспавненном круге при нове, мультитик урона и прекращение вне зоны, заряд
    безвреден, 6 тиков × 6 = 36). tsc чисто, smoke 17 зелёный. Визуально: заряд полосы (стоит,
    заполняется) → active (полная красная, вращается); нова со случайным зелёным кругом рядом с
    игроком. Сборка 611 KB.
- [x] **Случайный порядок паттернов, фазовая ротация разнообразия, медленный долгий спин (2026-12-30).**
  - Порядок: `pickPattern` — случайный выбор через seeded RNG мира (без немедленного повтора
    последнего; `lastPatternId` в контроллере); `forceNextPattern` — тестовый хук дл фиксации
    первого паттерна. `patternCursor` оставлен для совместимости.
  - Фазы (разнообразие растёт): phase_1 — только направленные касты и AoE (slam, cleave, charge,
    quake, bolt, cross); phase_2 — +4 вращающихся (spin_bar/cross cw/ccw); phase_3 — +нова
    (енрейдж). Триггеры: phase_2 при 60% hp, phase_3 при 30% hp. Темп: `FIELD_RECOVERY_SCALE`
    = { phase_3: 0.6 } (recovery ×0.6 → смена паттернов быстрее) через
    `createBossController({ recoveryScaleByPhase })`.
  - Спин: скорость 120→40°/с (крест 60→25°/с), длительность случайная: `randomActiveMs`
    {min,max} (bar: 2400–4000, медиана 3200; cross: 2800–4400, медиана 3600), ролл при входе
    в бит через RNG мира, `BossAttackState.activeMsRolled`; тик-кап считается от ролла.
    Валидация randomActiveMs.
  - Тесты: **139/139** (+3: случайный порядок без немедленных повторов и фазовые ограничения;
    фазовое разнообразие p1⊂p2⊂p3 + темп phase_3; ролл длительности в [min,max], разброс и
    медиана). boss.test.ts: makeSetup форсит 'nova' (11/11). Обновлены 14 field-тестов:
    armWith(force), фаза-2 для спинов (dropToPhase2), нова только в phase_3 (dropToPhase3),
    скорость/длительность из конфига. tsc чисто, smoke 17 зелёный (первый cue — любой phase_1:
    SLAM|CLEAVE|CHARGE|QUAKE|BOLT|CROSS и не SPIN/ENRAGE). Сборка 612 KB.
- [x] **Неуязвимость кастующего во время енрейджа (2026-12-30).**
  - `Actor.invulnerable?: boolean` — рантайм-флаг (не def): в `previewDamage` блокирует ВЕСЬ
    урон (pure включительно — проверка стоит ПЕРВОЙ, до pure-ветки), `execute` по
    неуязвимой цели отклоняется с причиной 'target is invulnerable'. Обычные immunity не
    тронуты.
  - `BossPatternStage/Def.invulnerableWhileCasting?: boolean` + валидация; `syncCasterInvulnerability`
    в тике контроллера: флаг у босса = бит в telegraph/active, снимается в recovery (окошко
    наказания открыто как раньше), на смерти и в `resetBossFight` (leash).
  - Контент: nova (енрейдж) — `invulnerableWhileCasting: true`.
  - Вид: босс ЗОЛОТОЙ, пока неуязвим; в HUD «engaged (phase_3) · invulnerable».
  - Тесты: **141/141** (+2: блок всего урона и автоатаки в касте, pure тоже 0, урон снова
    проходит в recovery (25),; очистка флага на leash-ресете). tsc чисто, smoke 17 зелёный.
    Сборка 613 KB.
- [x] **Шаг 6.2 — миньоны / деплои / хазарды (2026-12-30).**
  - Движок: `engine/sim/summons.ts` — `spawnSummons` (через спавн-события пайплайна
    minionSpawn/deployablePlace/hazardArm → материализация актора, seeded RNG),
    `tickSummons` (миньоны идут к игроку + ближний удар по кулдауну; хазарды: arm → пульс
    урона в радиусе → lifespan; деплои: пульс статуса в радиусе → lifespan),
    `clearSummons` (на leash/смерть владельца), реестр `world.summons.byId`. Данные —
    `ActorDef.summonBehavior` (armMs/pulseMs/lifespanMs/abilityId/statusId/effectRange/
    attackEveryMs) и `BossPatternStage/Def.summon: SummonSpec[]` (defId/count/radius/
    jitter/placement); валидация + refs (summon.defId → actors, summonBehavior.abilityId/
    statusId → реестры). Хук в тике босса: спавн при входе в бит (телеграф).
  - Контент: `adjutant` (миньон, 40 hp, ближний удар 6), `acid_pool` (хазард: arm 500,
    пульс 700 на 5, lifespan 5200, r2.4, неуязвим), `frost_totem` (деплой: chill-статус
    каждые 900, lifespan 6000, r4.5). Паттерны: `adjutants` (2 миньона, фаза 2+),
    `acid_trail` (линия + 2 лужи, фаза 2+), `frost_totem` (кольцо + тотем, фаза 3).
    Фаза 2: +3 паттерна с призывами (всего 6+4+3=13 в фазе 3).
  - Вид: миньоны оранжевые, хазарды лаймовые, деплои голубые (ViewActor.kind расширен);
    HUD «adds N»; автоатака игрока бьёт призывов; призывы удаляются на leash-ресете;
    отлад. хук `window.__pd` в main.ts.
  - Тесты: **147/147** (+6: спавн через события + детерминизм; миньон идёт/бьёт/убивается/
    умирает с владельцем; хазард arm→пульсы→вне радиуса безопасно→lifespan; деплой
    chill-стаки→lifespan; хук паттерна: 2 адъютанта на телеграфе + HUD adds + leash-клир;
    валидация summon/summonBehavior + refs). tsc чисто, smoke 17 зелёный. Сборка 620 KB.
- [x] Шаг 6.2 — миньоны/деплои/хазарды СДЕЛАНО (см. выше: summons.ts + 3 паттерна призывов).
- [x] **Шаг 9 — подготовка к GitHub: CI/Pages-деплой + ZIP (2026-12-30).**
  - **`.gitignore`:** `node_modules/`, `game/bundle.js(.map)`, `release/`, `dist/`, `_site/`,
    `polydungeon.html`, логи, `.scratch/`, `.DS_Store`/`Thumbs.db` и т.п. Артефакты сборки в
    репозиторий не коммитятся — их создаёт CI.
  - **`.github/workflows/deploy.yml`:** push в `main` (или ручной запуск) → `npm ci` →
    `npm run typecheck` → `npm test` → `npm run build` → `release/polydungeon.html` копируется
    как `_site/index.html` (внешних ассетов у игры нет — три.js и весь код инлайнятся) →
    `actions/configure-pages@v6` + `actions/upload-pages-artifact@v5` +
    `actions/deploy-pages@v5` (официальный actions/deploy-pages), permissions
    `pages: write` + `id-token: write`, environment `github-pages`, concurrency-группа `pages`.
    Версии экшенов сверены с latest-релизами (checkout v7, setup-node v7.2).
  - **README.md:** описание игры, управление, команды (`npm run build`, `npm test`,
    `npm run serve`, `typecheck`, `test:browser`), структура проекта и инструкция включения:
    Settings → Pages → Source: GitHub Actions.
  - **Найден и исправлен баг свежего клона:** `scripts/build-single.mjs` писал в `release/`,
    не создавая каталог → в CI `npm run build` падал бы с ENOENT (в рабочей области каталог
    существовал). Добавлен `mkdirSync(dirname(OUT), {recursive:true})`; выход побайтно тот же.
  - **Проверка:** ZIP распакован в чистый каталог → `npm ci` → `tsc` → **168/168** →
    `npm run build` (631 KB) → `_site/index.html` md5 совпадает с `release/polydungeon.html`;
    на чистой копии также зелёный браузерный smoke (17/17).
- [x] **Шаг 8 — AI-движок v2 (интенты, цепочки, профили) + хук + починка призывов (2026-12-30).**
  - **Причина «миньоны не призывались»:** бой длился ~5 с (босс 400 hp против ~71 dps
    автоатаки), фазы 2–3 пролетали мгновенно, а призывы — только с фазы 2.
    **Исправлено:** FIELD_BOSS.maxHp 400 → **1600** (~26 с боя, все три фазы и адды
    успевают: проверено — phase_1→2→3, max adds 2, «adds N» в HUD).
  - **AI v2 (`engine/sim/ai.ts`):** два профиля на одном ядре скоринга —
    `basic` (обычные враги: вес+дистанция+анти-спам, без интентов/цепочек) и
    `full` (боссы/элита: **интенты** + **цепочки**). Интенты (evaluateIntents):
    engage (игрок близко), zone (далеко), summon (арена пуста), exploit (игрок
    обездвижен), hook (вне мили, в пределах хука, есть LOS), ultimate (phase_3);
    у паттернов — `ai.intents: { intent: affinity }` (суммируется в скор).
    **Цепочки:** `ai.followUp: { patternId, onlyIfPulled? | onlyIfFrozen?, ttlMs? }` —
    босс «вооружает» план кастом; план срабатывает, когда условие созрело
    (сразу — для хука; по TTL — для тотема, копящего заморозку), переживает
    промежуточные касты до TTL; собственный сэмплер `sawFrozen` у плана.
    В `lastDecision` — `intent` и `viaChain`; HUD строка «AI: <паттерн · интент · chain>».
    Фолбэк: всё на КД → гейт игнорируется.
  - **Хук (`engine/sim/pulls.ts` + PullSpec на бите):** `applyPull/tickPulls/isPulled/
    clearPulls`; движение через `resolveMove` (не тянет сквозь стены; упёрся — стоп);
    на активном окне бита `beat.pull`: цели в danger-зоне, ≤ maxRange,
    **requireLineOfSight** → `segmentBlocked` (Liang–Barsky по препятствиям):
    колонна между боссом и игроком = промах. Контент: паттерн **hook**
    (линия 16×2, aimAtPlayer, pull 420 мс стоп 3.4, hook_hit 6, КД 5 с,
    followUp cleave onlyIfPulled) + **две колонны** в арене (blockers) + трос-визуал
    (зона-цвет 'link', голубая линия в 2D и 3D) + `hook_hit` 6.
    Доп. цепочка: **frost_totem → nova** (onlyIfFrozen, ttl 12 с) — заморозка
    копится тотемом, затем энрейдж.
  - **Тесты:** +5 в ai.test.ts (интенты, профили basic/full, цепочки/план/TTL/sawFrozen,
    rememberCast+arm, pull feasibility) +5 в field.test.ts (хук тянет и стопится на
    stopDistance; колонна блокирует, на открытом — ловит; уворот не ловится + КД хука;
    hook→cleave chain; фар/близко пики: ranged vs melee, cleave на дистанции — только
    chain-шаг). Итого **168/168**, tsc чисто, smoke OK (поправлен опрос первого каста:
    «PUNISH WINDOW» — не телеграф; + HOOK в допустимые phase_1 касты), сборка **631 KB**.
  - **Замечания по поведению (замерено):** бой ~26 с; 7–10 кастов за бой; far-игрок
    получает hook/bolt/charge, близкий — cleave/slam/cross; hook→cleave срабатывает
    на каждом успешном подтягивании; уворачивающийся игрок не ловится; nova-цепочка
    редкая (нужна заморозка + готовая нова; ~1 раз в 2–3 минуты при стоящем в мили).
- [x] **Шаг 7 — большая арена босса + AI-движок решений (2026-12-30).**
  - **Арена:** BOSS_COURT 26×18@(32,0) → **31.2×24@(33.6,0)** (досягаемость ±15.0×±11.4,
    макс. дистанция 18.8; стены теперь целиком внутри FIELD_ARENA ±50). Пересчитано:
    ENRAGE_RADIUS 13.5→**17.5** (99.6% площади), кольца slam 4.2/8.5/**19.0** (и 3-я волна
    safe ring), кресты/бары 22→**32**, charge/acid_trail линии 12→**16**, bolt-aabb 12×3→
    **16×3**. Тесты: радиус enrage читается из паттерна (не хардкод), парковка игрока вне
    радиуса 17.5 = (+15,+11).
  - **AI-движок (`engine/sim/ai.ts`)** — босс **сам решает, что кастовать**:
    `scorePattern` (range-бэнд по дистанции игрока, farBonus/closeBonus, addsPenalty,
    анти-спам recent-окно ×0.35, запрет немедленного повтора ×0.05, новизна
    +0.12/пропуск до ×6, per-pattern cooldown-гейт → 0, детерминированный пер-паттерн
    jitter (FNV-хэш + один сид-ролл) — никаких глобальных тай-брейков);
    `choosePattern` (детерминированный выбор лучшего; если всё на КД — гейт игнорируется);
    `rememberCast` (память: recent-окно 4, таймстампы, счётчики пропусков);
    `buildAiSituation` (дистанция до игрока, адды, время); `candidatesForPhase`.
  - **Контент:** `BossPatternDef.ai` (валидация в definitions.ts): у всех 14 паттернов —
    weight/range/bonuses; nova = ульта (weight 1.3, cooldownMs 22000), slam 6с, cleave 4с,
    charge/quake/bolt 5с, cross 7с, спины 7–8с, adjutants/frost_totem 9с, acid_trail 6с;
    addsPenalty на призывных (не спамить аддов). `forceNextPattern` сохранён (тесты/дебаг).
  - **Поведение (замерено):** игрок близко → доминируют cleave/slam; далеко → charge/bolt;
    nova кастуется ~раз в 22с; адды → adjutants не перекастовывается; сид → идентичная
    последовательность (детерминизм).
  - **Тесты:** `tests/unit/ai.test.ts` +11 (range/far/close/adds/anti-spam/cooldown/
    детерминизм/кандидаты фазы/интеграция: реакция на дистанцию, не-стакинг аддов,
    детерминизм последовательности). Итого **158/158**, tsc чисто, smoke OK, сборка **624 KB**.
- [x] **Событие смены фазы (2026-12-30):** при переходе phase_1→2 (60% HP) и phase_2→3
  (30% HP) босс на 1.2 с неуязвим, снимает активные статусы через `statusRemove` и
  отложенные AI-цепочки, не начинает новые атаки; в HUD — `· phase shift` и подсказка
  «PHASE SHIFT — boss invulnerable!», в рендере — голубой цвет босса. Переход
  откладывается до завершения текущей атаки; leash-сброс очищает состояние окна.
  Тесты: 173/173.

- [x] **Параллельные угрозы (2026-12-30):** второй слот атаки (`backgroundAttack`, максимум
  2 каста: main + фон). Паттерны с `parallel: true` (`BossPatternDef.parallel`) кастуются в
  фоне при `parallelThreats: true` (поле включено): bolt (все фазы), acid_trail (фаза 2+),
  frost_totem (фаза 3; его chain-план → nova читает следующее main-решение). Фон уважает
  AI-кулдауны (bolt 9 с) и не трогает учёт AI-цепочек main-ротации; переход фазы откладывается,
  пока жив любой слот; `activeAttacks()` — main первой. В `field-view` телеграфы обоих слотов,
  подсказка main-каста, HUD: `· bg <patternId>`. Тесты: 181/181.

- [x] **Хук и миньоны (2026-12-30):** диагноз по симуляции боя — хук по движущемуся игроку
  не срабатывал никогда (прицеливание фиксировалось в начале 900-мс телеграфа при полосе
  шириной 2 и скорости игрока 6: уворот всегда успевал; на мили-дистанции босс его не выбирал —
  pull в упор бессмыслен). Фикс: `aimTrackLockMs` (паттерн/бит — данные): прицел трекает первого
  игрока весь телеграф и лочится за 300 мс до актива (хук в поле: `aimTrackLockMs 300`,
  `pullMs 420→650`, AI-банд хука от 4 ед.; `scorePattern` не выбирает pull-паттерн, если цель уже
  внутри `stopDistance`). Миньоны-адъютанты шли сквозь колонны (прямой сдвиг `pos` в `tickSummons`):
  теперь заголовок даёт `navigationPoint` (обход стен по углам в `collision.ts`), а шаг резолвится
  через `resolveMove` как у игрока. Тесты: 205/205 (трекинг/лок/поимка §6.8, навигация вокруг
  колонны, уворот непрерывным движением).

- **Очередь идей боёв (rogue-like × souls-like) — статус по текущему коду (2026-12-30):**

     Q3. **Композитные паттерны — реализовано:** `dangerAreas` описывает union нескольких danger zones
         (например, полоса + кольцо); overlapping areas дают один hit. `safeMode:'intersection'`
         требует нахождения игрока во всех safe segments, а legacy `dangerArea` сохраняет union-safe
         поведение. `lane_ring` в phase_2/3 — игровой пример; detonation, persistent ticks, pull,
         perfect dodge, safeSpawn и view-model поддерживают композит.
     Q4. **Cursed/blessed — реализовано; кровотечение — не реализовано:** `cursed`
         (наносишь ×0.8, получаешь ×1.3) и `blessed` (наносишь ×1.2, получаешь ×0.8)
         длятся 10 с, повторное применение только обновляет duration. Они активируются
         только explicit `statusApply` от actor/summon: cursed — opposing faction,
         blessed — own faction. Pure damage остаётся exempt. Историческое значение
         curse outgoing ×1.2 из старой версии Q4 больше не используется. «Кровотечение»
         (движение в красной зоне добавляет стак) ещё не реализовано.
     Q5. **Живая арена — реализовано:** на phase_3 `stepField` спавнит `FIELD_LAVA_SPEC`
         (lava pool ring outside the safe rectangle), pools пульсируют уроном, а leash/reset
         удаляет кольцо и сбрасывает `fight.lavaLaid`.
     Q6. **Шипы / стены перед разгоном — реализовано:** charge спавнит два `spike_trap`
         вдоль aim и временные `tempWalls` с TTL 1900 мс. Spike pulse наносит урон и применяет
         knockback через `KnockbackSpec`/`tickKnockbacks`; отдельный airborne-статус не нужен.
     Q7. **ArenaDef-модификаторы боёв — реализовано:** каталог `game/content/arena-modifiers.ts`
         содержит `elemental_surge` (fire ×1.25, ice ×0.75), `slippery_floor` и `echo`;
         `rollArenaModifier` даёт 25% результата `none`. В `createField` выбранный modifier
         подключается к damage pipeline, `world.slippery` и boss controller `echoEverySecondCast`;
         выбор использует seeded RNG при создании FieldSession.
     Q8. **Perfect dodge — реализовано; stagger отложен:** выход из зоны за <150 мс до детонации —
         бафф скорости/кд («adrenaline»). Наказывает жадность, вознаграждает чтение.
         Активный button dodge добавляет invulnerability на 0.2 с; perfect dodge даёт
         invulnerability + `adrenaline`, обычный — только invulnerability. Cooldown 2000 мс.
         **Stagger по-прежнему не включён автоматически**: общий ability runtime уже есть,
         но правило стана босса за 3 хита в окне наказания не даёт нужного темпа боя
         на авто-атаке; движковые примитивы `isBossStaggered`/`recoveryCut` сохранены.
     Q9. **LOS для boss damage — реализовано в opt-in объёме:** `bossHitHasLineOfSight` в
         `engine/sim/boss.ts` проверяет `AbilityDef.requireLineOfSight` через `segmentBlocked`
         от `state.origin` к цели как в `detonate`, так и в `tickDamage`. `bolt_hit` и `hook_hit`
         включены в `FIELD_ABILITIES`; существующие LOS ability runtime и hook pull не изменены.
         Это не универсальное правило для execution или abilities без флага.
     Q10. **Элитники на том же контроллере — реализовано (2026-12-30):** отдельная `elite`-сцена
         использует `createEliteArena` и тот же `BossController`/паттерн-каталог (slam-танец,
         cross, спины, призывы и execution). Elite actor не имеет `phase`; `phaseLess` controller
         ignores boss phase eligibility and rejects phase transitions. Boss arena phases,
         modifiers и lava ring не перенесены. Есть hub portal, categorized debug teleports/AI
         controls, textual/mobile HUD и JSON/save compatibility; balance ещё не настроен.
     Q11. **Rogue-награда после боя — отложено:** выбор из 3 реликвий-модификаторов
         (статы/паттерн); экономику/XP по брифу не трогаем — только крючок «реликвия = модификатор».
         Награда пересматривается только после core abilities, variations/combinations и
         balance/abuse checks.

     **Deep AI core — отдельный будущий milestone:** открытое многократное тактическое
         планирование, групповая координация и адаптивное поведение ещё НЕ реализованы.
         **Combat initiative follow-up:** every creature needs an explicit turn/action
         priority for the deep-AI milestone. Pattern `weight` and target-facing are not
         substitutes for initiative priority.
         **Bounded AI v2 increment уже реализован:** явные многошаговые цепочки через optional
         `followUp.next`; следующий шаг армируется только после consumption текущего `viaChain`-шага.
         Это не group coordination/adaptive behavior и не big-bang Deep AI core. Текущий AI v2
         (`AiSituation`/`AiMemory`, профили `basic`/`full`, скоринг и `followUp`) остаётся фундаментом
         для последовательных апгрейдов; Q10 и последующие контентные milestones могут служить
         интеграционными проверками этих апгрейдов.

     **Актуальная очередь после Q10:** core ability system → ability variations/combinations →
     balance and abuse/problem checks → только затем reconsider Q11 boss-fight rewards.
     Q10 — первый интеграционный шаг, а не основание сразу открывать награды. Кровотечение из Q4
     остаётся отдельной идеей. Separate future milestone — Deep AI core; bounded multi-step
     `followUp.next` increment реализован, но skeleton AI models всё ещё НЕ реализованы:
     skeleton data/static view/locomotion не означают AI для skeleton enemies. Stagger по Q8,
     bleeding, Deep AI/group coordination/adaptive AI remain future work.

## Визуал (2026-12-30)

- **Рендер-бэкенд: three.js + InstancedMesh (WebGL2)**, рендер-адаптер читает только `ViewState`.
- **Legacy-актёры отображаются кубами/квадратами разного цвета** (player — синий,
  enemy — красный, boss — фиолетовый, recovery-окно — зелёный).
- **Минимальный foundation enemy assembly (2026-12-30):** `ActorDef.assembly` содержит
  сериализуемые data-only parts (`box | sphere | cylinder | cone`), локальные offset/size,
  оригинальную hex-палитру и необязательный `rotationYDeg`. `createEnemyAssembly` валидирует
  и клонирует assembly при создании content data. `ViewActor.parts` получает
  глубокой копией от view-адаптеров; `Actor` остаётся gameplay-only. Оба renderers
  поддерживают primitives: Three.js — instanced геометрии, Canvas2D — top-down силуэты.
  В crossfire trial обычный `trial_guard` использует оригинальную геометрию PolyDungeon.
  Добавлены data-only skeleton joints/sockets, их валидация и pure static resolve
  attachments (`engine/core/skeleton.ts`). View-адаптеры resolve socketed assemblies,
  а оба renderer используют полученные primitive transforms. View-адаптеры также применяют
  presentation-only procedural idle/walk poses; generic flyer/crawler joint motion подготовлен
  для следующих content stages. В Crossfire есть обычные legacy guard, biped и quadruped.
  Serializable flyer/crawler skeleton + assembly examples зарегистрированы в DefinitionSet
  для debug summoning в manual range вместе с biped/quadruped. Все четыре ordinary enemy
  используют общий simple pursuit и opt-in basic pattern AI; отдельные skeleton AI models
  по-прежнему не реализованы.
- **Debug-only pattern AI (2026-12-30):** обычные enemy definitions используют basic profile
  с allow-list `cleave`/`quake`/`cross`; debug `warden` использует full profile и authored
  recursive chain. Map placements пусты, а debug buttons — единственный маршрут для
  AI-test spawning. Scene-owned controllers сохраняются при chunk suspend и JSON restore.
- **Simple enemy pursuit (2026-12-30):** `engine/sim/enemy-movement.ts` добавляет
  deterministic movement к nearest living player для `enemy`/`boss`/`elite` с положительным
  speed. Используются существующие status speed, cast/dodge ownership, collision и navigation;
  `speed: 0`, minions и attached locomotion остаются под своими правилами. Boss/elite pursue
  только в активном сражении и не двигаются во время telegraph/active. Это не Deep AI,
  групповая координация или skeleton AI.
- **Opt-in locomotion (2026-12-30):** `ActorDef.locomotion` описывает serializable waypoints,
  а `Actor.components.locomotion` хранит live patrol state. `ground` использует обычную
  wall/actor collision; `fly` игнорирует static walls в существующей 2D flat, сохраняя bounds и actor
  separation. Casts root movement, dodge сохраняет приоритет, statuses меняют speed. Component
  включается в actor/world/session JSON; текущие scene content его не активируют. Vertical/full
  3D flight, animated rig и внешние 3D-модели пока не реализованы. Q10 elite content
  реализовано на legacy controller без боссовых фаз; это не skeleton AI и не анимированная rig-модель.
  Primitive assembly остаётся definition/view-only; его Actor/world serialization ещё не согласована.
  External assets не копируются.
- **Ability runtime (2026-12-30):** `engine/sim/abilities.ts` реализует activation из
  `InputCommand.actions`, targeting/range/AoE, damage/status effects, timed casts,
  absolute-time cooldowns, cancellation и JSON-сохраняемое состояние actor component.
  `animationId`/cast progress передаются в `ViewActor` как data-only cue; анимационный
  skeletal mesh/rig для этого пока не нужен и не реализован.
- **Правило способности и UI (2026-12-30):** `dodge` — единственная активная
  геймплейная кнопка (Space / тач-кнопка внизу справа); направление — текущий input
  движения, не `facing`. Обычный dodge: invulnerability 0.2 с; perfect dodge по Q8:
  invulnerability + `adrenaline`; cooldown 2000 мс. Автоматический `slash` вызывается
  через `requestAutoCast`; остальные способности пассивные/автоматические, других
  активных ability-контролов нет. Мобильный shell, настройки и codex можно готовить
  постепенно, но gameplay-dependent UX следует за валидированным игровым циклом.
- Для модульных врагов следующим слоем нужны: animation clips/full 3D rig, vertical flight
  и skeleton AI models; Q10 elite content уже является интеграционной проверкой controller/patterns.
  Opt-in ground/fly patrol runtime уже есть. Базовая content validation,
  data-only primitive assembly, skeleton contract, examples для всех четырёх категорий,
  статический renderer integration и procedural view animation также уже есть; ability runtime
  сам по себе меш-сборку не создаёт.

## Ограничение доставки (зафиксировано 2026-12-30)

- Игра запускается **в браузере**: один HTML-файл открывается на телефоне или ПК без установки.
  Это **НЕ APK**, не app-store-приложение, не нативная сборка.
- Следствия для архитектуры:
  - статический веб-билд; целевой артефакт — **один self-contained HTML** (весь JS инлайн,
    ассеты data-URI/инлайн), открывается по double-click (file://) и с любого статик-хостинга;
  - параллельно — статическая папка `dist/` (index.html + assets) для хостинга/PWA
    (manifest + service worker для «Add to Home Screen» и оффлайна — опционально, по https);
  - никаких серверных зависимостей в рантайме; никаких внешних CDN-загрузок (всё в бандле);
  - рендер — **WebGL2** (широко поддержан мобильными браузерами), НЕ WebGPU-only;
  - тач-управление на телефоне (виртуальный стик) — отдельный input-адаптер, как клавиатура;
  - звук — через WebAudio с учётом autoplay-политики (инициация по жесту ввода);
  - сборка браузерного бандла — отдельный build-шаг (esbuild), ядро и тесты остаются Node-only.
- APK/нативная упаковка — вне скоупа.

## Базовые решения
1. **Стек:** **TypeScript** + `node --test` (через `tsx`), чистое ядро без DOM.
2. **Именование:** **PolyDungeon**. Корень `engine/`, `game/`.
3. **Баланс:** дефолты pure-damage/execution в `engine/core/config.ts` помечены как
   `INACTIVE_PROPOSAL` и не применяются в бою. Обычный immunity эффективен; map-clearing не используется.

## Направление продукта (2026-12-30)

- Целевая форма — браузерная RPG: хаб/локации → бой с мелкими мобами (ресурсы) → вход на арены с боссами.
- Карта не ограничена размером мира: ограничивают видимые/активные сущности и память. Multi-scene
  increment реализован (отдельные World-сцены + порталы), а chunk loading/выгрузка и JSON-сохранение
  состояния между save-сессиями уже работают через `chunks.ts` и `persistence.ts`. Дальнейшие шаги —
  culling через spatial hash и инстансинг для больших сцен.
- Модификаторы карт (бафы/дебафы к типам урона) — данные ArenaDef + чистая стадия в previewDamage.
- Экономика/лут/XP не реализованы.
