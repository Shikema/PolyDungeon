> **Исторический технический документ.** Актуальный статус и приоритеты ведутся в [`PolyDungeon_STATUS.md`](PolyDungeon_STATUS.md). Ниже сохранена техническая спецификация; текущие AI/lifecycle добавления и проверенные числа собраны в начале раздела 0 и в [`AI_REPORT.md`](AI_REPORT.md). Не использовать старые снимки тестов как текущий контракт.
>
> **Migration note (2026-12-30):** multi-scene `SceneCatalog`/`WorldSession`, chunk suspension
> и visual-only boss pits в этом документе — исторический pre-migration contract. Текущий
> runtime — explicit `MapRuntime` в `game/map-session.ts` с v2 `game/map-persistence.ts`.

# PolyDungeon — техническая спецификация движка и игровой логики

**Назначение:** описание контрактов, алгоритмов, формул, чисел контента, порядка шагов
симуляции, сборки и тестов по состоянию кода на 2026-12-30.

**Как читать:** код в `engine/`, `game/`, `tests/` — источник истины; этот документ —
его карта и спецификация. При расхождении верен код. Актуальный статус:
`PolyDungeon_STATUS.md`. Исторический план и очередь идей Q1–Q11:
`PolyDungeon_PLAN.md`.

---

## 0. Снимок состояния (на момент написания)

- Реализованы шаги 1–8 плана: ядро определений → чистый боевой пайплайн → симуляция →
  вертикальный срез с 3D-рендером кубами → слои статусов и призывов → большая арена
  босса + AI-движок решений (v2) → интенты/цепочки/профили + хук с LoS + починка призывов.
- **Multi-scene map:** активная браузерная карта — `hub` с пятью порталами,
  `training`, `trial`, `manual`, `boss` и `elite`. Контракты — `engine/core/scene.ts`
  (включая visual labels), runtime — `engine/sim/scene.ts`, эффекты зон —
  `engine/sim/scene-effects.ts`, сессия — `game/world.ts`, контент — `game/content/scenes.ts`.
  Центральный портал hub открывает старую босс-арену: `createBossArena` использует legacy
  `FieldSession`, поэтому phases, summons, telegraphs и leash работают в активной карте.
  Отдельный `elite` портал открывает `createEliteArena`: тот же controller/patterns,
  но actor без `phase`, без boss phase transitions/modifiers/lava. Manual test range сохранён.
  Подписи локаций и порталов рендерятся обоими renderer adapters.
- **Chunk lifecycle + persistence:** `engine/sim/chunks.ts` задаёт сетку и загружаемую
  окрестность; `game/world.ts` выгружает и загружает актёров вокруг игрока. `game/persistence.ts`
  предоставляет JSON-safe `serializeWorldSession` / `deserializeWorldSession` и
  `worldSessionToJSON` / `worldSessionFromJSON`. Снимок включает все сцены, suspended-актёров,
  summons/pulls/knockbacks, perception/flow-field, RNG, simulation queue, zone timers,
  scene-owned ordinary/debug AI controllers и legacy `FieldSession`/`BossController`.
  Old snapshots without `aiControllers` rehydrate from fresh actor definitions. Legacy boss
  arena — один persistent chunk. Inactive status durations and due DoT ticks reconcile on the
  shared clock, including suspended actors; inactive movement and AI casting stay paused.
- **Ability runtime:** `engine/sim/abilities.ts` реализует discrete activation,
  targeting/range/AoE, damage/status effects, timed casts, absolute-time cooldowns,
  cancellation и data-only cast cues. Cast/cooldown state lives in the optional actor
  `abilities` component and is included in world/session JSON. Automatic slash goes
  through `requestAutoCast`; `AbilityDef.autoCast` is an explicit passive/auto-cast flag.
  **`dodge` is the only active gameplay control.** It is a discrete movement action,
  not an `AbilityDef`: Space on PC and a bottom-right DODGE button on touch. Direction
  comes from current movement input, never `facing`. Ordinary dodge grants 0.2 s
  invulnerability; perfect dodge (the existing Q8 danger-zone exit within 150 ms of
  detonation) grants invulnerability plus `adrenaline`. Cooldown is hardcoded at 2000 ms.
  Other abilities remain passive/automatic. Mobile shell, settings and codex may be
  prepared gradually, while gameplay-dependent UX follows a validated gameplay loop.
  Data-only primitive assemblies, skeleton joints/sockets, static pose resolution,
  view/renderer integration and presentation-only procedural view animation are implemented.
  Serializable biped/quadruped/flyer/crawler examples are registered for debug summoning in
  the manual content; all four use generic simple pursuit plus the opt-in basic pattern AI.
  Opt-in `ActorDef.locomotion` and `Actor.components.locomotion` ground/fly patrol are implemented;
  current scene content does not activate them. Fly ignores static walls in the existing 2D plane
  while retaining bounds and actor separation; vertical/full 3D flight is still NOT implemented.
  Animated rigs and external models are also still NOT implemented. **Skeleton AI models are NOT
  implemented**: generic pursuit is not a skeleton-specific AI model.
  Q10 elite content is implemented separately on the existing controller without boss phases.
  Locomotion state is included in actor/world/session JSON. Primitive assembly remains
  definition/view-only: Actor/world snapshots retain gameplay state and `defId`, not a duplicate
  assembly; fresh definitions resolve the primitive view parts after session restore.
- **Arena combat increments:** Q3 composite boss danger areas/intersection safe regions, Q5 phase-3 lava arena, Q6 charge spikes/temporary walls/knockback,
  Q7 arena modifiers (`elemental_surge`, `slippery_floor`, `echo`), Q8 perfect dodge (stagger remains
  postponed), Q9 opt-in LOS for ordinary boss detonation and persistent ticks (`bolt_hit` and
  `hook_hit`), and Q10 phase-less elite content on the same controller/pattern catalog. See §13
  for the revised priority queue and exact scopes.
- **AI v2 bounded increment:** explicit multi-step tactical chains through optional
  `followUp.next` are implemented and connected to live content. Each continuation is armed
  only after the current `viaChain` step is consumed. `ActorDef.ai` declares `basic`/`full`
  profile and an optional pattern allow-list; `game/world.ts` owns the resulting controllers.
  Ordinary map placements are empty: debug buttons summon basic-AI enemies and the full-AI
  `warden` only in `manual`. The authored live chain is `hook → cleave → quake` (the last step
  requires the frozen condition). This does not implement group coordination or adaptive
  behavior, and the open-ended Deep AI core remains a separate future milestone (see §13).
  `engine/sim/enemy-movement.ts` separately provides simple deterministic pursuit; it is not
  Deep AI or skeleton AI. Skeleton AI models are still absent.
- Проверки: `npm run typecheck` — чисто; `npm test` — **363/363** юнит-тестов, включая live
  basic/full AI, recursive chain, debug-only roster, chunk/suspended persistence и inactive
  status/DoT coverage; браузерный smoke — все проверки пройдены; сборка — один самодостаточный
  HTML `release/polydungeon.html`.
- Сборка создаёт `release/polydungeon.html`; артефакт игнорируется Git и публикуется CI в Pages.
- Управление: клавиатура (WASD/стрелки) + тач-стик; **атака автоматическая**. Единственная
  активная геймплейная кнопка — `dodge`: `Space` / DODGE внизу справа, direction — текущий
  movement input, invulnerability 0.2 с, perfect — + `adrenaline`, cooldown 2000 мс.
  Отладочное меню ⚙ (телепорты по сценам, пауза, скорости 1/2/4/8×, тестовые
  статусы/урон/убийства, **Save session / Load session** через `localStorage`).

---

## 1. Стек, сборка, команды

- TypeScript 5.6, **strict**, `module`/`moduleResolution`: **NodeNext** (все относительные
  импорты — с расширением `.js`), `target` ES2022, `lib` ES2022+DOM, `noEmit: true`,
  `include: [engine, game, tests]`. `package.json` имеет `"type": "module"`.
- Единственная runtime-зависимость: **three ^0.188.0** (используется ТОЛЬКО
  `game/render/renderer3d.ts`). dev: `typescript`, `esbuild`, `tsx`, `playwright`,
  `@types/node`, `@types/three`, `acorn`.
- Скрипты `package.json`:
  - `test`: `node --import tsx --test tests/unit/*.test.ts`
  - `typecheck`: `tsc --noEmit`
  - `build:bundle`: `esbuild game/main.ts --bundle --format=iife --minify --sourcemap --target=es2020 --outfile=game/bundle.js`
  - `build`: `npm run build:bundle && node scripts/build-single.mjs`
  - `serve`: `node scripts/serve.mjs` (порт 4173, слушает 0.0.0.0)
  - `test:browser`: `node tests/browser/smoke.mjs` (нужен `npx playwright install chromium`)
- Команды проверки:
  ```
  npm run typecheck
  npm test
  npm run build
  npm run serve         # http://0.0.0.0:4173 → release/polydungeon.html
  npm run test:browser  # Playwright smoke (нужен npx playwright install chromium)
  ```

---

## 2. Дерево модулей (строки — ориентир объёма)

```
engine/
  core/                     — ЧИСТОЕ ядро: без DOM, без живого состояния (кроме типов)
    types.ts        44      — DamageType, Element, StatusKind, ActorKind, Team, PhaseId, PHASE_ORDER
    math.ts         43      — Vec2, add/sub/scale/len/dist/norm/clamp/lerp, Circle, AABB, circleHit, pointInCircle, pointInAABB, circlesOverlap
    rng.ts          39      — mulberry32 с getState/setState
    schema.ts       33      — Validator, validateShape, isString/isNonEmptyString/isNumber/isPositiveNumber/isRecord/isBoolean
    registry.ts     67      — Registry<T> с валидатором и checkRefs
    config.ts       31      — INACTIVE_PROPOSAL (только неактивные предложения!)
    events.ts      156      — дискриминированный union CombatEvent + фабрики
    results.ts     116      — результаты пайплайна + attribution
    definitions.ts 1031     — ВСЕ определения + валидаторы + DefinitionSet + cross-refs
    assembly.ts     119     — data-only parts/assemblies, pure constructor, validation, cloning
    skeleton.ts     262     — data-only joints/sockets, validation, static pose resolver
    locomotion.ts   70      — serializable ground/fly patrol definitions, validation and cloning
    scene.ts        314     — SceneCatalog/SceneDef/SceneArea/zone/portal data + validation
    combat-contracts.ts 70  — PreviewFn/ApplyFn/ResolveEventFn/CombatPipeline(Deps)/PureDamageOptions
    combat.ts      610     — preview/apply/resolveEvent/createCombatPipeline/collectDotTicks/commitStatusTimers
    status.ts       89      — effectiveModifiers, speedMultiplier, damageTaken/DealtMultiplier, isStunned, hasStunStatus
    index.ts        15      — реэкспорт всего core
  sim/                      — живые модели состояния (тоже без DOM)
    actor.ts       ~186     — Actor, StatusInstance, Ability/Dodge/Locomotion components, createActor, attach/detach/hasComponent, isAlive
    world.ts        159     — World, Bounds, Obstacle, createWorld, add/get/remove/actorCount, allocateSpawnId, serialize/deserialize
    scene.ts        142     — детерминированный runtime: текущая сцена, enter/exit зон, порталы/no-bounce
    scene-effects.ts 63     — status/damage/safe zone rules через combat pipeline
    flowfield.ts    281     — deterministic flow-field steering for mass minions
    perception.ts   70      — shared sightings and LOS-aware perception
    chunks.ts       152     — chunk grid, loaded neighbourhood and JSON chunk snapshots
    input.ts        82      — InputCommand (+dodge), DodgeRequest, idleCommand, commandFromKeys, KeyMapping, normalizeCommand
    dodge.ts        87      — discrete movement dodge, 0.2 s invulnerability, 2000 ms cooldown, serializable state
    locomotion.ts   88      — deterministic ground/fly waypoint movement, collision and status/cast/dodge ownership
    enemy-movement.ts ~109  — simple deterministic enemy/boss/elite pursuit, contact and collision/navigation
    collision.ts   ~541     — SpatialHash, queryCircle, clampToBounds, pushOutOfRect, resolveMove, segmentBlocked, firstBlockingObstacle, navigationPoint
    pulls.ts       229     — PullState, applyPull, isPulled, clearPulls, tickPulls   (НЕ реэкспортируется из sim/index!)
    simulation.ts  ~257     — FIXED_STEP_MS, Simulation, createSimulation, pause/resume, enqueueCommands, stepFixed, advance, stepWithInputs
    abilities.ts   426     — activation, targeting/effects, casts, absolute-time cooldowns, cast cues
    boss.ts        1177    — контроллер босса: state machine, геометрия зон, safeSpawn, tickBoss, detonate, tickDamage, applyBeatPull
    ai.ts          497     — движок решений: память, ситуация, интенты, скоринг, цепочки, профили   (НЕ реэкспортируется из sim/index!)
    summons.ts     386     — SummonInstance/Registry, spawnSummons, tickSummons, clearSummons       (НЕ реэкспортируется из sim/index!)
    index.ts        15      — exports actor/world/input/abilities/dodge/locomotion/enemy-movement/collision/simulation/boss/scene/chunks + core/status
  adapters/                 — DOM-адаптеры (вне чистого ядра)
    input-keyboard.ts  74   — KeyboardInputAdapter
    input-touch.ts    177   — createTouchControls (виртуальный стик), isTouchDevice, STICK_RADIUS=48
game/
  content/scenes.ts 274     — ACTIVE MAP: hub + training + trial + boss, portals, zones and labels
  content/skeletons.ts 241    — serializable biped/quadruped/flyer/crawler skeletons and assemblies
  assembly-view.ts 21      — view-only assembly cloning, socket resolution and procedural pose input
  procedural-animation.ts 85 — presentation-only idle/walk/fly/crawler joint overrides
  actor-label.ts   160     — display names, HP metadata and screen-space nameplate layout
  auto-cast.ts     85      — automatic slash activation and cooldown synchronization
  world.ts         539     — multi-scene session + chunk load/unload and suspended actor state
  persistence.ts   429     — complete JSON-safe WorldSession / FieldSession snapshots
  world-view.ts    245     — ViewState adapter for the active scene, boss HUD and chunk count
  content/arena-modifiers.ts 53 — Q7 modifier catalog and seeded roll (elemental surge, slippery floor, echo)
  content/field.ts 614      — LEGACY field/boss content, reused by the boss scene
  field.ts         370      — field session: createField/createBossArena/stepField (БЕЗ DOM)
  field-view.ts    341     — fieldView(session) → ViewState (HUD, зоны, тетеринг)
  view-state.ts     93      — ViewState/ViewZone/ViewActor/ViewWall/ViewLabel
  debug-menu.ts    186     — DOM-меню отладки + Save session / Load session
  render/renderer3d.ts 1027 — three.js: legacy cubes + instanced primitive part pools, zones, camera
  render/renderer2d.ts 465  — alternate Canvas2D adapter (unit-tested; not used by main runtime)
  main.ts          334     — точка входа: цикл, ввод, HUD, overlay, debug, localStorage save/load, window.__pd
  index.html        ~35     — каркас страницы + маркер <script src="./bundle.js"></script>
scripts/
  build-single.mjs  16      — инлайн game/bundle.js в release/polydungeon.html
  serve.mjs         14      — статический сервер (:4173, / → release/polydungeon.html)
tests/
  unit/*.test.ts   289 теста, включая chunks/persistence, skeleton и locomotion content (см. §10)
  browser/smoke.mjs new     — Playwright smoke: boss portal, labels, chunks и localStorage save/load
release/polydungeon.html    — собранный однофайловый билд
```

Правила импорта: `engine/core` НЕ импортирует `engine/sim` по значениям (только типы —
`combat.ts`/`combat-contracts.ts` берут типы `World`/`Actor` из `../sim/*.js`;
`registry.ts` — самодостаточен). `game/*` (кроме `render`/`main`/`debug-menu`) DOM не
трогает: `field.ts` и `field-view.ts` запускаются в Node (их гоняют юнит-тесты).

---

## 3. Инварианты архитектуры (жёсткие правила проекта)

1. **Разделение симуляции и рендера**: движок — 2D-симуляция в мировых координатах;
   runtime рендер — всегда 3D-кубы (three.js), включая touch-устройства. Canvas2D
   adapter остаётся отдельным unit-tested адаптером, но main не переключается на него
   автоматически и не использует его как WebGL fallback.
2. **Чистое ядро**: в `engine/` нет DOM/canvas/three; всё детерминировано сидом
   (`world.rng`, mulberry32) — одинаковый ввод ⇒ побайтно одинаковое состояние.
3. **Один боевой путь**: прямой урон, DoT-тики, контратаки, execute, статусы, спавны,
   начало босс-атаки — всё идёт через `CombatEvent` → `preview` (чисто) → `apply`
   (мутирует ТОЛЬКО через результат). `apply` ничего не пересчитывает из события.
4. **`preview` НЕ мутирует** мир. `resolveEvent = preview + apply`.
5. **Рендер видит только `ViewState`** (мап-агностичный view model). Рендереры не знают
   про `FieldSession`, паттерны и босса. Вся «нечёткая» геометрия (aim-поворот,
   рост телеграфа, спин) разрешается в `game/field-view.ts` в мировые зоны.
6. **Контент — данные**: паттерны/статусы/абилки/акторы описаны в `game/content/field.ts`.
   Код босса не знает конкретных паттернов; паттерн «cross» не привязан к боссу — его
   можно отдать элитному мобу на том же контроллере; Q10 использует существующий full profile,
   но это не skeleton AI.
7. **Неактивные предложения** (pure/execution-баланс) живут ТОЛЬКО как
   `INACTIVE_PROPOSAL` в `engine/core/config.ts` и не являются живыми числами.
8. **Мобильный UX**: тач-стик слева, авто-атака, кнопки атаки НЕТ; единственная активная
   геймплейная кнопка — DODGE внизу справа. «Ничего не исчезает»
   (проверено smoke-тестом: игрок рендерится и в дальнем углу карты).
9. **Отладка видима**: ошибки показываются баннером (`showNotice`), а не молчат.
   `window.__pd = { session, restart, goToScene, getView, save, load }` — ручка для консоли/Playwright.
10. Тесты — на `node --test` + `tsx`, без браузера для юнитов (кроме smoke).

---

### Active multi-scene map (2026-12-30)

- `hub` — безопасный spawn и пять видимых порталов: `training`, `trial`, центральный `boss`,
  `manual` и `elite`.
- `training` — chill/burn поля, манекены для авто-атаки, укрытия и возвратный портал.
- `trial` — круг опасности с пересекающимся зелёным safe core; safe подавляет
  статусные/уронные эффекты зон, обычный combat pipeline остаётся неизменным.
- `boss` — отдельная сцена со старой босс-ареной. `WorldSceneInstance.field` содержит
  legacy `FieldSession`; общий игрок переносится между сценами без дублирования actor.
  Вход в court arm'ит бой, выход/leash сбрасывает boss и summons, return portal сохраняет HP.
- `manual` — отдельный test range с существующими enemy/summon debug controls.
- `elite` — Q10 field-backed arena: same controller and complete pattern catalog, no actor
  phase, boss phase triggers, arena modifiers or phase-3 lava ring.
- `SceneCatalog` валидирует bounds/spawns/формы зон, labels и цели всех порталов. `tickScene`
  возвращает enter/exit зон и не более одного перехода за тик; `portalConsumed`
  защищает от мгновенного возврата через портал на spawn назначения.
- Каждый `WorldSceneInstance` хранит собственный `World`, актёров, zone timers и chunk grid.
  При переходе игрок переносится с HP/статусами, а состояние актёров локации сохраняется.
  Вне загруженной окрестности актёр снимается с live `World`, но остаётся в
  `suspendedActors` со своими summon/pull/knockback записями; при загрузке восстанавливается
  тот же объект. Canonical `actorOrder` сохраняется в снимке, поэтому итерация мира остаётся
  детерминированной. Auto-attack работает только с live актёрами; view additionally presents
  retained suspended actors so the fitted playground shows the complete scene without activating them.
- `game/persistence.ts` сохраняет и активную, и неактивные сцены, включая suspended-актёров.
  JSON не содержит definitions/pipeline/DOM; при восстановлении fresh session предоставляет их.
  Legacy boss arena используется как один persistent chunk, поэтому mid-fight controller
  state не разрывается на части.
- HUD показывает `Chunks: loaded / total`; debug menu имеет Save session / Load session.
- Явные `SceneLabelDef` попадают в `ViewState.labels` и рисуются Canvas2D и Three.js;
  portal map labels используют destination name, а info-zone instructions вынесены в явные scene signs.
- Playground framing (2026-12-30): `worldSessionView` задаёт `focusRect` для hub/training/trial,
  а dormant boss scene frames both the court and its entrance. The runtime always uses the
  Three.js view, including on touch devices; touch input is independent of the renderer.
  The Canvas2D adapter is not selected automatically. The 3D renderer applies this
  overview framing on landscape; on portrait it follows the player with a bounded zoom
  instead of fitting the full rectangle.
- Playground accents (2026-12-30): both renderers draw a subtle 4-unit floor grid and neutral
  target rings for live targets. Player, hazards and deployables are excluded; this is presentation only.
- Enemy status plates (2026-12-30): ordinary enemies/dummies and bosses receive optional display
  name/HP metadata and compact nameplates with HP bars in Canvas2D and Three.js. Screen-space
  placement keeps plates readable on desktop and portrait mobile without covering one another.
  Players and minion/hazard/deployable summons retain their existing presentation; target rings
  and all combat/simulation rules are unchanged.
- Приёмка: `tests/unit/scene.test.ts` (12 тестов), `chunks.test.ts` (3), `persistence.test.ts`
  (4) + browser smoke (27 проверок). Старые field/boss тесты продолжают проверять legacy-модель
  и не удаляются.

## 4. Ядро (`engine/core`)

### 4.1 `types.ts`
```ts
type DamageType = 'physical' | 'magical' | 'holy' | 'cursed' | 'pure';
type Element    = 'fire' | 'ice' | 'lightning' | 'void' | 'none';
type StatusKind = 'poison' | 'curse' | 'burn' | 'slow' | 'stun' | 'shield' | (string & {});
type ActorKind  = 'player' | 'enemy' | 'boss' | 'minion' | 'deployable' | 'hazard';
type Team       = 'player' | 'enemy' | 'neutral';
type PhaseId    = 'phase_1' | 'phase_2' | 'phase_3' | 'phase_4';
const PHASE_ORDER = ['phase_1','phase_2','phase_3','phase_4'];
isDamageType(x), isElement(x), phaseIndex(id) (бросает на неизвестной),
nextPhase(id): PhaseId | null
```
`Element` отделён от `DamageType` и НИКОГДА не накладывает статус сам по себе.

### 4.2 `math.ts`
`Vec2 {x,y}`; `vec, add, sub, scale, len, dist, norm (len||1), clamp(v,min,max), lerp`;
`Circle {pos,r}`, `AABB {x,y,w,h}`; `circleHit(a,b)` (dist ≤ r1+r2),
`pointInCircle`, `pointInAABB`, `circlesOverlap` (строго <).

### 4.3 `rng.ts` — mulberry32 (точный код)
```ts
export interface RNG { next(): number; int(maxExclusive: number): number;
  range(min: number, max: number): number; getState(): number; setState(s: number): void }
export function createRNG(seed: number): RNG {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (m) => Math.floor(next() * m),
    range: (min, max) => min + next() * (max - min),
    getState: () => s, setState: (st) => { s = st >>> 0; } };
}
```

### 4.4 `schema.ts`
`Validator = (v: unknown) => string | null`; `validateShape(obj, shape, path='')` проверяет
поля-валидаторы, возвращает список ошибок с путями; готовые валидаторы: `isString`,
`isNonEmptyString`, `isNumber` (finite), `isPositiveNumber`, `isRecord`, `isBoolean`.
(Определения используют собственные развёрнутые валидаторы, см. 4.9.)

### 4.5 `registry.ts`
`class Registry<T extends {id:string}>`: конструктор `(validator?: (v:unknown)=>string|null)`;
`register(def)` — ошибки: нет id / дубликат / невалидно (сообщение `Registry.register: invalid 'id': ...`);
`get(id)` (бросает), `tryGet(id)`, `has(id)`, `ids()`, `size()`, `all()` (в порядке вставки);
`checkRefs(refs: (def)=>string[], other: Registry)` → `['\'id\' references missing \'ref\'', ...]`.

### 4.6 `config.ts`
```ts
export const INACTIVE_PROPOSAL = {
  pureDamage: { behavior: 'bonus-vs-immune', charges: 1, targets: 1, bonusVsImmune: 1.5 },
  execution:  { mobThreshold: 0.2, bossTelegraph: 1.0, escapeWindow: 0.5, targetLimit: 1,
                poisonCap: 5, curseCap: 5 },
} as const;
export type InactiveProposal = typeof INACTIVE_PROPOSAL;
export function readInactiveProposal(): Readonly<InactiveProposal>;
```
Единственное живое использование: `pureBonusVsImmune()` в `combat.ts` читает
`INACTIVE_PROPOSAL.pureDamage.bonusVsImmune` (1.5), при невалидном значении fallback 2.

### 4.7 `events.ts` — `CombatEvent` (union) + фабрики
- `DamageEvent {kind:'damage', sourceId, targetId, damageType, element?, amount, abilityId?, baseType?}`
  (`baseType` — только для `pure`: исходный тип для проверки immune-матчапа).
- `DotTickEvent {kind:'dotTick', sourceId, targetId, statusId, damageType, amount, tick, abilityId?}`
- `CounterattackEvent {kind:'counterattack', sourceId, targetId, damageType, amount}`
- `StatusApplyEvent {kind:'statusApply', sourceId, targetId, statusId, duration?, stacks?, abilityId?}`
  (наложение статуса ВСЕГДА явное; element ничего не накладывает).
- `ExecuteEvent {kind:'execute', sourceId, targetId, abilityId?, patternId, phase, inDangerZone}`
- `StatusRemoveEvent {kind:'statusRemove', sourceId, targetId, statusId}`
- `MinionSpawnEvent {kind:'minionSpawn', sourceId, minionDefId, pos}`
- `DeployablePlaceEvent {kind:'deployablePlace', sourceId, deployableDefId, pos}`
- `HazardArmEvent {kind:'hazardArm', sourceId, hazardDefId, pos}`
- `SummonRemoveEvent {kind:'summonRemove', sourceId, targetId, reason}` — expiry, owner death,
  dead/missing actor/definition, or fight reset; removal mutates through this event/result path.
- `BossAttackEvent {kind:'bossAttack', sourceId, patternId, phase}`
Фабрики: `damageEvent, dotTickEvent, counterattackEvent, statusApplyEvent, statusRemoveEvent,
executeEvent, minionSpawnEvent, deployablePlaceEvent, hazardArmEvent, summonRemoveEvent, bossAttackEvent`.

### 4.8 `results.ts` — результаты пайплайна
- `Attribution {sourceId, abilityId?, damageType, element?, isExecution, tick?}`
- `DamageResult {kind:'damage', source:'damage'|'dotTick'|'counterattack', targetId, requested, blocked, dealt, lethal, attribution}`
- `ExecuteResult {kind:'execute', sourceId, targetId, patternId, phase, executed, reason?, attribution}`
- `StatusResult {kind:'statusApply', targetId, statusId, applied, reason?, durationMs?, tickEveryMs?,
  tickAmount?, tickDamageType?, modifiers?, perStack?, stunAtStacks?, freeze?: {statusId, durationMs, modifiers?},
  sourceId, abilityId?, attribution:{sourceId, abilityId?}}`
- `StatusRemoveResult {kind:'statusRemove', targetId, statusId, removed, reason?}`
- `SummonRemoveResult {kind:'summonRemove', targetId, removed, reason?}`
- `SpawnResult {kind:'spawn', spawnedId, actorKind:'minion'|'deployable'|'hazard', defId, ownerId, pos, spawnIndex, phase?}`
- `BossAttackResult {kind:'bossAttack', sourceId, patternId, phase, accepted, reason?}`
- `NoopResult {kind:'noop', reason}`
- `CombatResult = union перечисленных`.

### 4.9 `definitions.ts` — определения и валидация

**`StatusDef`**: `{id, kind, durationMs>0, tick?: {everyMs>0, amount≥0, damageType}, maxStacks?,
modifiers?: {speedMult?, damageTakenMult?, damageDealtMult?}, perStack?, stunAtStacks?,
freezeStatusId?}`.
Валидация `validateStatusDef`: id/kind непустые; durationMs>0; maxStacks (если есть) целое ≥1;
perStack boolean; `stunAtStacks` целое ≥1 и ТРЕБУЕТ `freezeStatusId` (и наоборот: freezeStatusId
требует stunAtStacks); modifiers: speedMult ≥0 finite, damageTakenMult/DealtMult >0 finite;
tick: everyMs>0, amount≥0, damageType валидный. Логика модификаторов: применяются ОДИН раз на
статус; `perStack` → `1 + (v−1)*stacks`; 0 стаков (съеденный билдап после фриза) → нейтрально.

**`AbilityDef`**: `{id, damageType, element?, baseAmount≥0, cooldownMs?, castTimeMs?, range?,
areaRadius?, targeting?: 'self'|'nearestEnemy'|'nearest'|'point', requireLineOfSight?,
animationId?, isExecution?, appliesStatusIds?}`. Execution и наложение статусов — явные
флаги/ссылки. `point` требует `areaRadius>0`; `animationId` — только идентификатор презентации,
не модель или skeleton. Общий runtime (`engine/sim/abilities.ts`) активирует действия из
`InputCommand`, выбирает цели, применяет damage/status через `CombatEvent`, ведёт absolute-time
кулдауны и один cast на актора. `isExecution` в общем activation отклоняется: execution остаётся
только через явный `ExecuteEvent` с boss/pattern/phase/danger-zone контекстом.

**`SummonBehavior`**: `{armMs?, pulseMs?, lifespanMs?, infiniteLifetime?, groundZone?, abilityId?,
statusId?, effectRange?, attackEveryMs?}` (все числа >0 при наличии). `infiniteLifetime` is an
explicit definition-wide opt-in; scene-specific effects should use the spawn-spec override instead.
**`SummonSpec`**: `{defId, count (целое ≥1), radius? (≥0, default 5), jitter? (≥0, default 1.5),
placement?: 'ring'|'random'|'forward', offsets?, infiniteLifetime?}`. The per-spawn flag overrides
the definition choice; absent hazard/deployable lifetime uses the finite 6000 ms default (plus the
existing hazard arming delay).

**`ActorDef`**: `{id, kind: ActorKind, team: Team, maxHp>0, radius>0, speed≥0, abilityIds?, immuneTo?: DamageType[], phase?: PhaseId (обязателен для kind 'boss'), summonBehavior?}`.

**`BossPatternAi`** (подсказки ИИ, читает `engine/sim/ai.ts`):
`{range?: {min?, max?}, weight? (default 1), farBonus?, farAt?, closeBonus?, closeAt?,
addsPenalty?, addsAt? (default 1), allowRepeat?, cooldownMs?, intents?: Record<string, number>,
followUp?: AiFollowUp}`.

**`AiFollowUp`**: `{patternId, onlyIfPulled?, onlyIfFrozen?, ttlMs?, next?: AiFollowUp}`.
`ttlMs` отсутствует ⇒ план **decision-scoped** (валиден только для СЛЕДУЮЩЕГО решения);
с TTL — живёт до `timeMs > armedAt + ttlMs`, переживая посторонние касты.
`next` — опциональное продолжение того же явного плана. Оно НЕ армируется заранее: после
потребления текущего `viaChain`-шага continuation становится pending со своим
`fromPatternId`, `armedAtCast` и TTL, отсчитываемыми от этого каста. Explicit `next`
имеет приоритет над собственным `followUp` паттерна для этого шага; без `next`
старое одиночное поведение сохраняется. Валидатор проверяет все уровни `next`, а
`validateReferences` — все их `patternId`.

**`PullSpec`**: `{maxRange>0, requireLineOfSight? (default true), pullMs>0, stopDistance≥0}`.

**`ZoneShape`** = объединение по `shape` + общие поля `offset? {x,y}`, `rotationDeg?`,
`spinDegPerSec?` (положительное = по часовой в экранных координатах, +x→+y):
- `circle {radius>0}` (центр = origin)
- `aabb {w>0,h>0}` (центр зоны = offset; сам rect центрирован на зоне)
- `cone {radius>0, angleDeg ∈ (0,360]}` (сектор с вершиной в origin, ось +x, angleDeg — полный угол)
- `ring {innerRadius>0, outerRadius>innerRadius}` (донат вокруг origin)
- `line {length>0, width>0}` (капсула origin→(length,0), полутолщина width/2)
- `cross {length>0, width>0}` (два перпендикулярных бара через центр зоны: по x и по y;
  rotationDeg 0 → «+», 45 → «X»)
- `bar {length>0, width>0}` (один бар через центр зоны вдоль локального +x; для спин-лучей)
**offset задаётся в ЛОКАЛЬНОЙ системе атаки** (до поворота) — поворот всего паттерна
вращает и offset вокруг origin.

**`SafeSpawnRule`**: `{radius>0, minDist≥0, maxDist≥minDist, bounds?: {w>0,h>0}}` —
случайный безопасный круг «рядом с игроком» (центр в [minDist, maxDist] от первого живого
игрока), целиком внутри: (а) порождённой зоны-опасности, если она `circle` (dist(центр,origin)
≤ dangerRadius − radius), (б) прямоугольника bounds вокруг origin (|cx−ox|+radius ≤ w/2 и то же
по y).

**`BossPatternStage`** (бит многостадийного паттерна):
`{telegraphMs>0, activeMs>0, dangerArea?, dangerAreas?: ZoneShape[], safeSegments?: ZoneShape[],
safeMode?: 'union'|'intersection', execution?, abilityId?, hint?, damageTickMs?,
spinDuring?: 'telegraph'|'active' (default 'telegraph'), safeSpawn?, summon?: SummonSpec[],
invulnerableWhileCasting?, randomActiveMs?: {min>0,max≥min}, pull?: PullSpec}`.
`dangerAreas` — Q3 composite footprint: области объединяются, а overlapping области дают один hit.
`dangerArea` и `dangerAreas` взаимоисключающие; `dangerArea` остаётся legacy fallback, а не
дополнительная зона. Для composite без явного `safeMode` safe segments по умолчанию комбинируются
как `intersection`; legacy `dangerArea` сохраняет `union` (любой safe segment достаточно).
Семантика: `damageTickMs` → активно́е окно ПЕРСИСТЕНТНО бьёт каждые damageTickMs (вместо
одной детонации в начале окна); `spinDuring:'active'` → зона стоит ПРИ ЗАРЯДКЕ и вращается
ЖИВОЙ в активном окне (персистентные спин-зоны); `randomActiveMs` заменяет activeMs
(равномерный ролл на входе в бит); `summon` спавнит призывы на старте телеграфа бита;
`invulnerableWhileCasting` — кастер неуязвим весь бит (телеграф+актив, НЕ recovery).

**`BossPatternDef`**: `{id, phases: PhaseId[] (непустой), telegraphMs?, activeMs?, recoveryMs>0,
dangerArea?, dangerAreas?, safeSegments?, safeMode?, damageTickMs?, spinDuring?, safeSpawn?,
summon?, invulnerableWhileCasting?, randomActiveMs?, pull?, stages?: BossPatternStage[], execution?,
abilityId?, aimAtPlayer?, ai?, hint?}`.
`stages` (если есть) ЗАМЕНЯЕТ single-shot поля; финальный `recoveryMs` открывает punish-окно
один раз после последнего бита. Валидатор: без stages обязательны telegraphMs/activeMs>0 и хотя бы
одна danger zone (ровно один из `dangerArea` или непустого `dangerAreas`); со stages — валидируется каждый бит;
проверяются все зоны, safeMode, summon-спеки, pull, safeSpawn, randomActiveMs, ai-поля
(включая intents и followUp).

**`DefinitionSet`** = `{statuses, abilities, actors, bossPatterns}` + `validateReferences(): string[]`.
`createDefinitionSet()` оборачивает валидаторы; `validateReferences` проверяет:
ability→statuses (`appliesStatusIds`); actor→abilities (`abilityIds`); pattern→abilities
(`abilityId` + `abilityId` всех stages); pattern→patterns (все `ai.followUp.patternId`,
включая рекурсивные `next`);
pattern→actors (все `summon[].defId`); actor→abilities (`summonBehavior.abilityId`);
actor→statuses (`summonBehavior.statusId`); status→statuses (`freezeStatusId`).

### 4.10 `combat-contracts.ts`
```ts
type PreviewFn = (event, world) => CombatResult;        // НЕ мутирует
type ApplyFn = (result, world) => void;                  // мутирует ТОЛЬКО по result
type ResolveEventFn = (world, event) => CombatResult;    // preview + apply
interface CombatPipeline { preview; apply; resolveEvent }
interface CombatPipelineDeps { definitions: DefinitionSet;
  mitigation?: (requested: number, target: Actor) => number }  // default — без изменений
```

### 4.11 `combat.ts` — пайплайн (точные ветки)

`previewDamage(world, p, deps)` — ядро, общее для damage/dotTick/counterattack:
1. target нет → `noop('no target ...')`; мёртв → `noop('target is dead')`.
2. `requested = max(0, amount)`.
3. **Модификаторы статусов** (если `damageType !== 'pure'`): `requested *= damageDealtMultiplier(src) * damageTakenMultiplier(target)`
   (src берётся из world по `p.sourceId`; если нет — 1). Чистый урон НЕ режется модификаторами.
4. Порядок проверок (важен!):
   - **`target.invulnerable === true` ПЕРВЫМ**: `blocked = requested; after = 0` — блокируется ВСЁ,
     включая pure. Флаг рантаймовый (не из def), ставит его движок (босс на enrage-касте).
   - `pure`: если `baseType` (default 'pure') ≠ 'pure' и цель иммунна к baseType →
     `after = requested * pureBonusVsImmune()` (1.5); иначе `after = requested`. Иммунитет и
     mitigation pure не трогают.
   - иммунитет: `target.immuneTo.includes(damageType)` → `blocked = requested; after = 0`.
   - `deps.mitigation?` → `after = max(0, mitigation(requested,target)); blocked = requested − after`.
5. `dealt = min(after, max(0, target.hp))`; `lethal = dealt >= target.hp && target.hp > 0`.
6. Attribution: `{sourceId, damageType, element, isExecution: p.isExecution ?? false, abilityId?, tick?}`.
   Возврат `DamageResult` с `source` ('damage'|'dotTick'|'counterattack'), requested/blocked/dealt/lethal.

`preview(event, world, deps)` — switch по kind:
- `damage` / `dotTick` / `counterattack` → `previewDamage` (tick прокидывается у dotTick).
- `execute`: attribution `{sourceId, damageType:'pure', isExecution:true, abilityId?}`;
  `checkExecutionContext`: `inDangerZone` обязательно true; source существует, жив, `kind==='boss'`,
  `phase` задан и равен `event.phase`; паттерн известен, `pattern.execution === true`,
  `pattern.phases.includes(event.phase)`. Далее: цель invulnerable → rejected ('target is invulnerable');
  нет цели / мертва → rejected. Иначе `{executed:true}`. (Порядок: контекст → invulnerable → цель.)
- `statusApply`: цель/живость/существование def; **кап стаков** — только явный `def.maxStacks`
  (если `existing.stacks + (event.stacks ?? 1) > maxStacks` → `applied:false, 'stack cap reached'`);
  результат фолдит из def: durationMs (event.duration ?? def.durationMs), tick-данные, modifiers,
  perStack, stunAtStacks; **freeze**: если `stunAtStacks` задан и `freezeStatusId` есть, и
  `nextStacks = (existing?.stacks ?? 0) + (event.stacks ?? 1) >= stunAtStacks` → в результат
  кладётся `freeze {statusId, durationMs, modifiers?}` из def фриз-статуса.
- `statusRemove`: цель есть и статус активен → `removed:true`.
- `minionSpawn` / `deployablePlace` / `hazardArm`: def актора должен существовать (иначе noop);
  позиция конечна; **`spawnIndex = world.nextSpawnIndex` резервируется в preview**,
  `spawnedId = \`${defId}_${spawnIndex}\``; если def — boss с phase, phase кладётся в результат.
- `bossAttack`: source существует/жив; паттерн известен; `source.phase === event.phase`
  (иначе 'phase mismatch'); `pattern.phases.includes(event.phase)`; иначе accepted:true.
- default → `noop('unknown event kind ...')`.

`apply(result, world)`:
- `damage`: `hp = max(0, hp − dealt)`; `hp <= 0` → `hp=0, alive=false`.
- `execute`: если `executed` → `hp=0, alive=false`.
- `statusApply`: если `applied`: существующий инстанс того же статуса — `remainingMs = max(cur, durationMs ?? cur)`,
  `stacks += 1`, дозаполнение пустых полей; иначе push нового `StatusInstance` (stacks 1, tickAccum 0, tickIndex 0,
  abilityId, tickEveryMs/Amount/DamageType, modifiers, perStack, stunAtStacks).
  Если `result.freeze`: у статуса-билдапа `stacks = 0, remainingMs = 0` (съеден); фриз-статус:
  существующий — `remainingMs = max(cur, freeze.durationMs)`, `stacks = max(1, stacks)`;
  иначе push нового инстанса с modifiers из freeze.
- `statusRemove`: если removed → фильтр статусов.
- `spawn`: `world.nextSpawnIndex = max(world.nextSpawnIndex, spawnIndex + 1)` (актёра материализует
  `summons.ts`, см. 6.9).
- `bossAttack`, `noop`: ничего.

`collectDotTicks(target, dtMs)`: чистое чтение; для каждого активного статуса с `tickEveryMs>0` и
`tickAmount>0`: `accum = tickAccumMs + dtMs`, пока `accum >= every`: `accum −= every; idx += 1`;
событие `dotTick` с `amount = tickAmount * max(1, stacks)`, `tick: idx`, `abilityId`. Не мутирует.
`commitStatusTimers(target, dtMs)`: персистит `tickAccumMs/tickIndex` и `remainingMs = max(0, remainingMs − dtMs)`.
`resolveEvent(world,event,deps)`, `createCombatPipeline(deps)`; реэкспорт `nextPhase, phaseIndex`.

### 4.12 `status.ts`
`EffectiveModifiers {speedMult, damageTakenMult, damageDealtMult}`; `effectiveModifiers(actor)` —
произведение вкладов всех статусов с `remainingMs > 0`; `contribution`: 0 стаков → нейтрально;
иначе per-stack формула либо фикс. `speedMultiplier`, `damageTakenMultiplier`,
`damageDealtMultiplier` — селекторы; `isStunned(actor) = speedMultiplier === 0`;
`hasStunStatus(actor)` — есть активный статус с `modifiers.speedMult === 0`.

---

## 5. Симуляция (`engine/sim`)

### 5.1 `actor.ts`
```ts
interface Stats { attack: number; defense: number }               // формулы не утверждены; default 0
interface StatusInstance { statusId, sourceId, remainingMs, stacks, tickAccumMs, tickIndex,
  abilityId?, tickEveryMs?, tickAmount?, tickDamageType?, modifiers?, perStack?, stunAtStacks? }
interface ActorComponents { statuses?: StatusInstance[]; abilities?: AbilityComponent; dodge?: DodgeComponent;
  locomotion?: { mode: 'ground'|'fly'; waypoints: Vec2[]; waypointIndex: number; speed: number; arrivalRadius: number };
  ai?: {controllerId}; minion?: {ownerId, defId}; deployable?: {ownerId, defId, expiresAtMs?}; hazard?: {ownerId, defId, armedAtMs?} }
interface Actor { id, defId, kind, team, pos: Vec2, vel: Vec2, hp, maxHp, stats, facing: Vec2,
  radius, speed, alive, immuneTo: DamageType[], invulnerable?, phase?: PhaseId, components }
createActor({id, def, pos?, stats?})  // hp=maxHp, facing {0,1}, alive true, immuneTo копия def;
  // def.locomotion создаёт owned LocomotionComponent; без него components остаётся {}
attach/detach/hasComponent (компоненты; двойной attach бросает)
isAlive(actor) = actor.alive && actor.hp > 0
```

### 5.2 `world.ts`
```ts
interface Bounds { minX, minY, maxX, maxY }
DEFAULT_WORLD_BOUNDS = { -1000,-1000,1000,1000 }
interface Obstacle { id, minX, minY, maxX, maxY }   // блокирует только движение (+LoS-проверки)
interface World { tick, timeMs, actors: Map<string, Actor>, rng: RNG, seed, nextSpawnIndex,
  bounds: Bounds, obstacles?: Obstacle[] }
  // модульные расширения: pulls?: PullState[] (pulls.ts), summons?: SummonRegistry (summons.ts)
createWorld({seed, bounds?, obstacles?})   // obstacles копируются
addActor (дубликат id → throw), getActor (нет → throw), removeActor, actorCount
allocateSpawnId(world, prefix): `${prefix}_${world.nextSpawnIndex++}`
serializeWorld(world): SerializedWorld {tick,timeMs,seed,rngState,nextSpawnIndex,bounds,obstacles,actors[]}
deserializeWorld(sw): World   // rng.setState(rngState); глубокая копия pos/vel/facing/stats/immuneTo/components
```

### 5.3 `input.ts`
`InputCommand {actorId, moveX, moveY, actions?: Array<string|{abilityId,targetId?,targetPos?}>, dodge?: boolean}`;
`DodgeRequest {actorId, direction: Vec2}` — direction снапшотится из moveX/moveY при enqueue;
`idleCommand(actorId)`;
`commandFromKeys(actorId, keys: Set<string>, mapping?)` — default mapping:
up `['ArrowUp','w','W']`, down `['ArrowDown','s','S']`, left `['ArrowLeft','a','A']`,
right `['ArrowRight','d','D']`; диагональ нормализуется; `KeyMapping {up?,down?,left?,right?}`;
`normalizeCommand` клэмпит длину вектора к 1.

### 5.4 `collision.ts`
- `actorCircle`, `actorsOverlap(a,b)`, `clampToBounds(pos, radius, bounds)` (вырожденные bounds → центр),
  `pointInBounds`.
- Spatial hash: `createSpatialHash(cellSize) {insert, query(x,y,radius), size}`; `buildGrid(world, cellSize?)`
  по живым акторам; `estimateCellSize` = max(16, 2*maxRadius). `queryCircle(world, center, radius)` —
  точная проверка dist < radius + a.radius после бродфазы.
- `pushOutOfRect(p, radius, minX,minY,maxX,maxY)`: ближайшая точка rect; если центр внутри — выталкивание
  через ближайшую сторону.
- **`resolveMove(world, actor, to, options?): Vec2`** (чистая; вызывают симуляция, пуллы и миньоны):
  `options.ignoreObstacles` используется только fly locomotion и пропускает static walls;
  1. `clampToBounds(to, radius, world.bounds)`;
  2. статические препятствия: 2 прохода `pushOutOfRect`, затем снова clamp к bounds;
  3. расталкивание с другими живыми акторами всегда остаётся: 3 итерации; игрок (`team==='player'`) выталкивается
     только из НЕ-игроков (`skipTeam = 'player'` — статичные враги не сдвигаются); при нулевом
     расстоянии сдвиг детерминированно по +x; после каждой итерации clamp к bounds.
- **`segmentBlocked(obstacles, a, b, radius=0)`** — Liang–Barsky проверка пересечения отрезка с
  прямоугольником, раздутым на radius. Используется для LoS ability casts, hook pull/AI и
  boss ordinary damage при `AbilityDef.requireLineOfSight === true` (Q9).
  Модульная функция — один источник истины для abilities.ts, ai.ts и boss.ts.
- **`firstBlockingObstacle(obstacles, a, b, radius=0)`** — первый (по списку) obstacle, чей
  раздутый прямоугольник пересекает отрезок `a→b`, или null. `segmentBlocked` построен на нём.
- **`navigationPath(obstacles, bounds, from, to, radius)`** — путь круга вокруг прямоугольных
  стен списком точек: A* по графу видимости (углы релевантных стен, раздутых на радиус+запас;
  тайлы временных стен сливаются в блобы, рёбра проверяются по СЫРЫМ rect). `navigationPoint` —
  его первая точка (`to`, если отрезок чист). Одно-обходной приём осциллировал на S-кривых вокруг
  двух колонн — граф коммитит сторону обхода. Массовое руление миньонов идёт НЕ через A* на
  каждого, а через flow field (`flowfield.ts`, §5.4b); A* остался фолбэком, когда готового поля
  ещё нет. Шаг всегда резолвится через `resolveMove`.
- **`resolveMove`** при ≥96 акторах разделяет тела через кэшированный пространственный хэш
  (ячейка 4, перестройка по штампу тика; кандидаты берутся живыми) вместо полного скана: на 1000
  врагах скан стоил ~340 мс/тик, хэш — ~11 мс/тик вместе с остальным тиком миньонов.

### 5.4b `locomotion.ts` — opt-in autonomous patrol

`engine/core/locomotion.ts` содержит serializable `LocomotionDef`:
`{ mode: 'ground'|'fly', waypoints: Vec2[] (non-empty), speed?, arrivalRadius? }`.
`createLocomotionDef` validates and deep-clones waypoints. `createActor` creates an owned
`Actor.components.locomotion` only when `ActorDef.locomotion` is present; absent components
preserve all legacy/input-driven behavior. `speed` defaults to `ActorDef.speed`, and
`arrivalRadius` defaults to `0.25` world units.

`tickLocomotion(world, dtMs)` runs inside `stepFixed` after ordinary input/dodge ownership
and before status timers. Ground movement uses normal `resolveMove`; fly movement passes
`ignoreObstacles: true`, so static walls are crossed while bounds and actor separation remain.
Waypoints cycle in order; one waypoint is a destination that holds within arrival radius.
`setLocomotionTarget(actor, target)` replaces the patrol with one destination. Casts root the
actor, active dodge keeps its velocity, and `speedMultiplier` applies slow/stun rules. The
view receives actual resolved velocity through `Actor.vel`, so procedural poses can use it
without any renderer/gameplay coupling. The component is plain JSON data and survives
actor/world/session snapshots. Current scene content does not activate it; vertical/full 3D
flight and AI-driven target selection remain separate future stages. Primitive assembly
serialization is not part of this locomotion contract and remains unreconciled.

### 5.5 `pulls.ts` (форсированное перемещение; НЕ в sim/index)
```ts
interface PullState { targetId, sourceId, startedAtMs, endsAtMs, stopDistance, speed }
applyPull(world, {sourceId, targetId, stopDistance, pullMs}): PullState | null
  // null: плохие аргументы, нет/мёртв актор, уже внутри stopDistance
  // speed = max(1, ((d − stopDistance) / pullMs) * 1000)  (ед./с)
  // повторный пулл того же targetId ЗАМЕНЯЕТ предыдущий
isPulled(world, actorId): boolean
clearPulls(world, sourceId?)     // без sourceId — все
tickPulls(world, dtMs)           // вызывать ПОСЛЕ шага движения
```
`tickPulls`: для каждого пулла: невалиден (актор/источник пропал, мёртв, `timeMs >= endsAtMs`) → снять
(живому target — vel=0); уже в `stopDistance` → vel=0, снять (прибыл); иначе
`step = min(d − stopDistance, speed*dt/1000)`, направление к источнику, `next = resolveMove(world, target, …)`
(стены/границы/акторы не пробиваются), `vel = u * speed` (для анимации); если сдвиг < 1e-4
(заблокировано геометрией) → vel=0, пулл снимается (сквозь стену НЕ тянет).

### 5.6 `simulation.ts`
`FIXED_STEP_MS = 1000 / 60` (≈16.667). `Simulation {world, pipeline, definitions?, paused,
accumulatorMs, pendingMoves: Map<actorId,{moveX,moveY}>, pendingActions: Array<{actorId, action}>,
pendingDodges: DodgeRequest[]}`.
`createSimulation(world, pipeline, options?)`, `pause`, `resume`.
`enqueueCommands(sim, commands)`: нормализует; **движение — персистентное намерение (последний
победил)** — остаётся в `pendingMoves` до перезаписи; actions — дискретные, копируются и копятся
в `pendingActions` (строковый хоткей или явная цель/точка); `dodge: true` добавляет одиночный
`pendingDodges` с нормализованным direction (не с `facing`).
`stepFixed(sim, dtMs = FIXED_STEP_MS)` (порядок детерминированный; paused → no-op; dt ≤ 0 → throw):
1. `world.timeMs += dtMs`;
2. потребляются `pendingDodges`: `requestDodge` проверяет живость/стун/cast/cooldown и ненулевой
   direction; активный dodge движется по сохранённому direction через `resolveMove`, не перезаписывая
   `facing`; обычный movement во время этого окна пропускается;
3. обычное движение: для каждого `[actorId, mv]` из `pendingMoves`: мёртвых/отсутствующих/активно
   dodging пропустить; активный timed cast корнит актора; акторы с `components.locomotion` пропускаются,
   чтобы autonomous tick не двигал их дважды; нулевой вектор — пропустить (но затем его vel обнулится
   в конце); `effSpeed = actor.speed * speedMultiplier(actor)` (slow/stun); `vel = mv * effSpeed`;
   `facing` = нормированный mv; `actor.pos = resolveMove(world, actor, pos + vel*dtSec)`; затем у всех
   акторов БЕЗ записи в `pendingMoves` и без активного dodge — `vel = {0,0}`;
4. `tickLocomotion(world, dtMs)` двигает только actors с opt-in component (§5.4b);
5. статусы: для каждого живого актора `collectDotTicks(actor, dtMs)` → `resolveEvent` каждого тика →
   `commitStatusTimers(actor, dtMs)`;
6. `tickAbilityCasts` завершает due-касты; мёртвый/стуннутый caster отменяет cast, кулдаун не возвращается;
7. `pendingActions` потребляются ровно один раз через `requestAbility` (unknown/cooldown/invalid target
   отклоняются без запуска кулдауна); мгновенные касты обрабатываются через тот же combat pipeline;
8. `world.tick += 1`.
`engine/sim/abilities.ts`: `requestAbility`, `activateAbility`, `tickAbilityCasts`,
`abilityCooldownRemaining`, `abilityCastView`, `cancelAbilityCast`. Cast/cooldown живут в optional
`actor.components.abilities`, поэтому существующая actor/world JSON-сериализация сохраняет их;
`game/persistence.ts` также сохраняет explicit actions в `pendingActions` и `pendingDodges`.
Dodge state живёт в optional `actor.components.dodge` (`cooldownUntilMs`, `activeUntilMs`,
`direction`, `speed`), поэтому actor/world/session JSON сохраняет и active window, и cooldown.
`components.locomotion` также является plain JSON data и сохраняется теми же actor/world/session
snapshot путями; это не меняет definition/view-only boundary для primitive assembly.
`advance(sim, dtMs)`: paused/≤0 → 0; `accumulatorMs = clamp(acc + dtMs, 0, FIXED_STEP_MS*10)`
(защита от спирали смерти); выполняет целые шаги `stepFixed(FIXED_STEP_MS)`, возвращает их число.
`stepWithInputs(sim, dtMs, inputs)` = enqueue + stepFixed.

### 5.7 `boss.ts` — контроллер босса

**Типы.** `BossAttackStage = 'telegraph'|'active'|'recovery'`;
`BossAttackState {patternId, stage, stageElapsedMs, origin, detonated, ticksDone,
spawnedSafe: ZoneShape[]|null, activeMsRolled: number|null, aimDeg, stageIndex}`;
`PatternBeat {telegraphMs, activeMs, dangerArea (first/legacy), dangerAreas, safeSegments?,
safeMode, execution?, abilityId?, hint?, damageTickMs?, spinDuring?, safeSpawn?, summon?,
invulnerableWhileCasting?, randomActiveMs?, pull?, aimTrackLockMs?}`;
`PhaseTrigger {hpBelow: number, to: PhaseId}`;
`BossController {bossId, initialPhase, current, attack: BossAttackState|null,
backgroundAttack: BossAttackState|null, parallelThreats: boolean, pendingPhase,
phaseTransitionMs, transition: {from, to, remainingMs, totalMs}|null,
patternCursor (legacy, только main-касты), forceNextPattern: string|null (тест/дебаг: следующий
main-паттерн именно этот), forceNextParallelPattern: string|null (тот же хук для фонового слота),
lastPatternId (только main-касты), aiMemory, aiProfile ('full' default), lastDecision? /
lastParallelDecision?: {patternId, score, ranked: {id,score}[], intent?, viaChain?}|null,
recoveryScaleByPhase, phaseTriggers, defs}`.
`isPhaseTransition(ctl)` — признак активного окна смены фазы. `activeAttacks(ctl)` — живые атаки
(main первой; максимум 2). `BossPatternDef.parallel?: boolean` — паттерн фонового слота: при
`parallelThreats: true` кастуется параллельно main-касту; без флага — никогда.

`patternBeats(pattern): PatternBeat[]` — stages → map в биты; иначе один бит из top-level полей.
Каждый бит нормализует `dangerArea`/`dangerAreas` в полный `dangerAreas` и сохраняет первую зону
в legacy `dangerArea`; невалидный бит (нет зоны/telegraphMs/activeMs) пропускается.

`createBossController(world, {bossId, defs, phaseTriggers?, recoveryScaleByPhase?, aiProfile?,
phaseTransitionMs?, parallelThreats?})`: босс обязан быть `kind==='boss'` и иметь `phase` (иначе
throw); `initialPhase = current = boss.phase`. `phaseTransitionMs` (по умолчанию 0) задаёт
длительность окна смены фазы; `parallelThreats` (по умолчанию false) включает фоновый слот.

**Геометрия.**
- `pointInZone(p, origin, zone, bodyRadius=0)`: `rot = rotationDeg ?? 0`; центр зоны в мире = `origin + R(rot)*offset`;
  точка переводится в локальный фрейм зоны (обратный поворот); затем:
  `circle` — dist ≤ radius; `aabb` — |dx|≤w/2 && |dy|≤h/2; `cone` — d ≤ radius и угол
  (atan2, нормализованный к [−180,180]) по модулю ≤ angleDeg/2 (d==0 → true);
  `ring` — inner ≤ d ≤ outer; `line` — капсула: `x = clamp(dx, 0, length)`, dist((dx,dy),(x,0)) ≤ width/2;
  `cross` — (|dy|≤w/2 && |dx|≤L/2) || (|dx|≤w/2 && |dy|≤L/2); `bar` — |dx|≤L/2 && |dy|≤w/2.
  Необязательный `bodyRadius` expanding danger geometry используется только Perfect Dodge для
  сохранения legacy player-radius behavior; ordinary detonation/ticks передают 0.
- `aimedZone(zone, aimDeg)` — копия с rotationDeg + aimDeg.
- `zoneRotationAt(zone, elapsedMs, aimDeg=0)` = `(rotationDeg ?? 0) + aimDeg + spinDegPerSec*elapsedMs/1000`.
- `isInDanger(pos, origin, pattern, aimDeg=0, beatIndex=0, beatElapsedMs=0, extraSafe=[], bodyRadius=0)`:
  взять бит; точка должна быть внутри **хотя бы одной** `dangerAreas` (с rotationAt), иначе false.
  Для legacy `safeMode:'union'` достаточно одного safeSegment; для `intersection` нужно попасть
  во все static safeSegments. `extraSafe` (spawnedSafe; БЕЗ aim-поворота) — независимый refuge,
  который всегда может спасти. Иначе true.
- `beatSpinElapsed(beat, stage, stageElapsedMs)`: при `spinDuring === 'active'` → active ?
  stageElapsedMs : 0; иначе (зарядка-спин) → active ? beat.telegraphMs : stageElapsedMs.
  `hitElapsed(beat, elapsedInActive)` = `beatSpinElapsed(beat, 'active', elapsedInActive)`.
- `resolveSafeSpawn(world, origin, beat)`: нет правила или нет живого игрока → null. Первый живой
  player-актор (px,py). Для legacy одиночного danger circle сохраняется старый dangerR/lim и
  детерминированный fallback. Для composite и не-круглых footprint кандидат проверяется через
  `pointInZone` против **union** `dangerAreas` (плюс bounds и дистанция до игрока); 96 seeded
  попыток и детерминированный fallback по кольцам, при отсутствии placement → null. Возврат:
  `[{shape:'circle', radius: rule.radius, offset: {x: cx−origin.x, y: cy−origin.y}}]`
  (offset в локальном фрейме origin; aim-поворот к spawnedSafe НЕ применяется).
- `aimAtFirstPlayer(world, origin)` — угол в градусах к первому живому player-актору (нет — 0).

**Жизненный цикл.**
- `resetBossFight(world, controller, pipeline)`: `current = initialPhase; attack=null; pendingPhase=null;
  patternCursor=0; lastPatternId=null; aiMemory=createAiMemory(); lastDecision=null;`
  боссу: `hp=maxHp; phase=initialPhase; invulnerable=false`; `clearSummons(world, pipeline, bossId)`;
  `clearPulls(world, bossId)`.
- `requestPhaseTransition(world, controller, to): {ok, deferred?, reason?}`:
  `to === current` → отказ (дубликат); `to !== nextPhase(current)` → отказ (пропуск/назад);
  `attack !== null` → `pendingPhase = to`, `{ok:true, deferred:true}`; иначе `applyPhase` немедленно.
- `applyPhase` (внутр.): `current = to; pendingPhase = null; boss.phase = to`.
- `isPunishWindow(controller)`; `bossStage(controller)`.
- `patternsForPhase(defs, phase)` — `defs.bossPatterns.all().filter(p => p.phases.includes(phase))`.
- `syncCasterInvulnerability(boss, controller)`: attack null или recovery → `invulnerable=false`;
  иначе `boss.invulnerable = (beat.invulnerableWhileCasting === true)` (текущий бит).

**`pickPattern(world, controller, candidates, origin?)`**:
1. `forceNextPattern` задан → снять его и вернуть (из candidates или из реестра), если найден;
2. `adds` = число живых саммонов `world.summons.byId` с `ownerId === bossId`;
3. `sit = buildAiSituation(world, at, controller.aiMemory, adds, world.rng.next(), controller.current)`
   — **один сид-ролл на решение** (джиттер);
4. `decision = choosePattern(candidates, sit, {profile: controller.aiProfile, lookup: id => defs.bossPatterns.tryGet(id)})`;
   null → случайный `candidates[rng.int(len)]`;
5. `lastDecision = {patternId, score, ranked, intent?, viaChain?}` — пишется всегда.

**`tickBoss(world, controller, dtMs, pipeline)`** — точный порядок:
0. Босса нет/мёртв → `attack=null; backgroundAttack=null; invulnerable=false; return`.
1. **Сэмплеры**: `samplePlanFrozen(world, aiMemory)`; если `!frozenSinceLastCast` — по ПЕРВОМУ
   живому player-актору: `speedMultiplier(a) === 0` → `frozenSinceLastCast = true` (break после
   первого живого игрока — читается только первый).
1b. **Окно смены фазы** (`transition !== null`): таймер уменьшается на `dtMs`, босс остаётся
   `invulnerable`, новых атак нет; по истечении окна флаг снимается и тик продолжается с
   остатком `dtMs`.
2. **Фазовые триггеры**: для каждого `trig` из `phaseTriggers`: `trig.to === current` → пропуск;
   иначе если `boss.hp <= trig.hpBelow * boss.maxHp` →
   `requestPhaseTransition(world, ctl, trig.to, pipeline)`.
   (Список [0.6→phase_2, 0.3→phase_3] применяется по порядку; переход через фазу невозможен, если
   босс «перепрыгнул» сразу ниже 0.3 — phase_3-запрос отклоняется, пока current=phase_1; сработает
   на следующем тике после phase_2.)
3. **Применение перехода и старты**: если pendingPhase задан и ОБА слота idle → `applyPhase`
   (окно смены фазы блокирует старты в этом тике). Иначе, пока pendingPhase пуст: main-слот
   (attack === null) → `tryStartAttack(..., 'main')` из пула non-parallel паттернов фазы;
   фоновый слот (parallelThreats && backgroundAttack === null) → `tryStartAttack(..., 'parallel')`
   из пула `parallel: true`. `tryStartAttack`: `pattern = pickPattern(...)` (форс-хук слота →
   `defs.bossPatterns.tryGet`); main: `patternCursor += 1`, `lastPatternId = pattern.id`;
   потреблённый chain-план снимается ДО `rememberCast` текущего шага; если у него есть
   `next`, продолжение передаётся в `opts.chain` и армируется внутри `rememberCast` уже
   после учёта текущего каста (свежие `armedAtCast`/TTL). Для фонового слота дополнительно
   передаётся `{background: true}`: фон не трогает учёт цепочек main-ротации
   (lastPatternId/pull/frozen/castsTotal), но ставит свои кулдауны и followUp-план;
   `res = pipeline.resolveEvent(world, bossAttackEvent({sourceId: bossId,
   patternId, phase: current}))`; не accepted или `patternBeats(pattern).length === 0` → старт не
   состоялся; иначе в слот ставится `BossAttackState {stage:'telegraph', stageElapsedMs:0, origin:
   boss.pos, detonated:false, ticksDone:0, spawnedSafe:null, activeMsRolled:null,
   aimDeg: pattern.aimAtPlayer ? aimAtFirstPlayer(world, origin) : 0, stageIndex:0}`.
   Фоновый слот уважает AI-кулдауны: если все его паттерны на кулдауне — слот простаивает (без
   fallback «игнорировать гейты», который есть у main-ротации).
4. **Продвижение стадий** (`advanceAttack(state, dtMs)` — отдельно для каждого слота, main первым;
   оба слота потребляют полный `dtMs` в параллельном времени; стартовавший в этом тике каст
   продвигается сразу):
   - `beats`, `beat = beats[clamp(stageIndex)]`; `activeMs = activeMsRolled ?? beat.activeMs`;
     `stageDuration`: telegraph → `beat.telegraphMs`; active → `activeMs`; recovery →
     `pattern.recoveryMs * (recoveryScaleByPhase[current] ?? 1)`.
   - **Aim-трекинг**: если `beat.aimTrackLockMs !== undefined` и stage==='telegraph' и
     `stageElapsedMs < telegraphMs − aimTrackLockMs` — `aimDeg = aimAtFirstPlayer(world, origin)`
     каждый тик (телеграф визуально следует за игроком); за `aimTrackLockMs` до актива прицел
     заморожен (окно уворотов). `BossPatternDef.aimTrackLockMs` (single-shot) и
     `BossPatternStage.aimTrackLockMs` — данные паттерна; валидация: конечное ≥ 0 и < telegraphMs бита.
   - **Вход в бит** (stage==='telegraph' && spawnedSafe === null): `spawnedSafe = resolveSafeSpawn(...) ?? []`;
     `activeMsRolled = beat.randomActiveMs ? world.rng.range(min,max) : beat.activeMs`;
     если `beat.summon?.length` → `spawnSummons(world, defs, pipeline, origin, bossId, beat.summon)`.
   - **Вход в актив** (stage==='active' && !detonated): если `damageTickMs === undefined` → `detonate(...)`;
     если `beat.pull !== undefined` → `applyBeatPull(...)`; `detonated = true`.
   - **Персистентный урон** (stage==='active' && damageTickMs !== undefined):
     `due = min(floor(stageElapsedMs / tickMs) + 1, ceil(activeMs / tickMs))`;
     пока `ticksDone < due`: `tickDamage(..., elapsedInActive = ticksDone * tickMs)`; `ticksDone += 1`.
     (Первый тик — сразу на входе в актив, elapsed=0; далее — на пересечении кратных tickMs.)
   - **Переход по времени**: `timeToNext = stageDuration − stageElapsedMs`; если `remaining < timeToNext`
     → `stageElapsedMs += remaining; remaining = 0`; иначе `remaining −= timeToNext; stageElapsedMs = 0`
     и переключение: telegraph→active; active→ если есть следующий бит: `stageIndex += 1`, stage=
     'telegraph', `detonated=false; ticksDone=0; spawnedSafe=null` (и новый ролл activeMsRolled — он
     перезапишется на входе в бит), иначе stage='recovery'; recovery→ `attack = null`.
5. В конце тика — `syncCasterInvulnerability(boss, controller)`.

**`applyBeatPull(world, controller, boss, pattern, state, beat, pull): boolean`**:
`elapsed = hitElapsed(beat, 0)`; для каждого живого player-актора: `isInDanger(actor.pos, origin,
pattern, aimDeg, stageIndex, elapsed, spawnedSafe)` (иначе пропуск); `dist(pos, origin) > maxRange + 1e-9`
→ пропуск; `pull.requireLineOfSight !== false && segmentBlocked(world.obstacles, origin, pos, 0)` →
пропуск (колонна/стена защищает); `applyPull(world, {sourceId: bossId, targetId, stopDistance,
pullMs})`; если успех → `pulled = true`. Если `pulled` → `aiMemory.pulledLastCast = true`.
Возвращает pulled.

**`detonate(world, controller, boss, pattern, state, pipeline)`**:
`beat`, `extraSafe = spawnedSafe ?? []`, `elapsed = hitElapsed(beat, 0)`.
- `beat.execution === true` → для каждого живого player-актора: `inDanger = isInDanger(...)`; ВСЕГДА
  отправляется `executeEvent({sourceId: bossId, targetId: actor.id, patternId, phase: current,
  inDangerZone: inDanger, abilityId: beat.abilityId})` (контекст перепроверяет пайплайн: не в зоне →
  rejected). Return.
- иначе нужен `beat.abilityId` (иначе return); `ability = defs.abilities.get(beat.abilityId)`; для
  каждого живого player-актора В зоне `bossHitHasLineOfSight` пропускает цель, если ability имеет
  `requireLineOfSight === true` и `segmentBlocked(world.obstacles, state.origin, actor.pos, 0)`
  true. Остальные цели получают `damageEvent({sourceId: bossId, targetId, damageType:
  ability.damageType, element: ability.element, amount: ability.baseAmount, abilityId: ability.id})`.

**`tickDamage(..., elapsedInActive)`**: execution-биты пропускаются; нужен abilityId; `elapsed =
hitElapsed(beat, elapsedInActive)`; живые player-акторы в зоне проходят тот же opt-in LOS check,
затем получают `damageEvent` с amount `ability.baseAmount`. Execution и abilities без флага
не меняют свое поведение.

### 5.8 `ai.ts` — движок решений (v2; «каст по ситуации, не по кубику»)

Дизайн: босс/элита/моб сами решают, ЧТО кастовать. Владелец (контроллер) хранит память и передаёт
снимок ситуации. Чистая детерминированная функция; единственная случайность — сид-ролл `jitter`,
переданный владельцем (+ фиксированный хэш паттерна для тай-брейков).

**Профили.** `AiProfile = 'basic' | 'full'`:
- `'basic'` (обычные враги): скоринг = weight × range fit + far/close/adds бонусы − анти-спам −
  новизна − кд + pull-feasibility + джиттер. Без интентов, без цепочек.
- `'full'` (боссы/элиты): + ИНТЕНТЫ (что нужно бою сейчас), аффинити паттернов к интентам,
  + ЦЕПОЧКИ решений (followUp-планы). У босса поля `aiProfile: 'full'` (default).

**Память.** `PendingFollowUp {patternId, fromPatternId, onlyIfPulled, onlyIfFrozen, expiresAtMs:
number|null, armedAtCast: number (castsTotal в момент вооружения), sawFrozen: boolean, next?: AiFollowUp}`.
`AiMemory {recentPatternIds: string[], lastPatternId: string|null, lastCastAtMs: Record<id,ms>,
castsSince: Record<id,number>, pulledLastCast, frozenSinceLastCast, castsTotal, pendingFollowUp}`;
`createAiMemory()` — все пустые/false.
Константы: `AI_RECENT_WINDOW = 4`, `AI_NOVELTY_PER_PICK = 0.12`, `AI_NOVELTY_CAP = 6`,
`AI_HOOK_MIN_DIST = 4`, `AI_HOOK_MAX_DIST = 16`.

**`rememberCast(mem, patternId, timeMs, followUp?, opts?: {background?, chain?})`** (мутирует):
push в `recentPatternIds` (обрезать до окна 4 сдвигом); `lastCastAtMs[id] = timeMs`;
для ВСЕХ ключей `castsSince` — `+1`, затем `castsSince[id] = 0`. Для обычного каста также
`lastPatternId = id`, `pulledLastCast = false`, `frozenSinceLastCast = false`, `castsTotal += 1`;
для background эти main-chain поля не меняются. Если передан `followUp` или `opts.chain` —
вооружить план `armedFollowUp = opts.chain ?? followUp`:
`{patternId: fu.patternId, fromPatternId: patternId, onlyIfPulled: fu.onlyIfPulled === true,
onlyIfFrozen: fu.onlyIfFrozen === true, expiresAtMs: fu.ttlMs !== undefined ? timeMs + fu.ttlMs : null,
armedAtCast: mem.castsTotal, sawFrozen: false, next?: cloned fu.next}`. `opts.chain` — explicit
continuation после consumption viaChain-шага и имеет приоритет над `followUp` паттерна.
Если ни followUp, ни chain НЕ переданы — существующий `pendingFollowUp` НЕ трогается
(решение о снятии — у владельца: `dropPendingFollowUp` при viaChain-шаге; просроченный/
decision-scoped план просто больше не разрешается, см. resolveFollowUp).

**`samplePlanFrozen(world, mem)`**: если план есть и `!sawFrozen`: по первому живому player-актору,
`speedMultiplier(a) === 0` → `sawFrozen = true` (вызывается каждый тик владельца — ловит момент,
когда фриз/стан был МЕЖДУ решениями). `dropPendingFollowUp(mem)` → `pendingFollowUp = null`.

**`AiSituation`**:
`{playerDist, losBlocked, playerDisabled, phase, adds, lastPatternId, recentPatternIds, timeMs,
lastCastAtMs, castsSince, pulledLastCast, frozenSinceLastCast, pendingFollowUp: PendingFollowUp|null,
castsTotal, jitter}`.
`buildAiSituation(world, origin, mem, adds, jitter, phase='phase_1')` (чистая): по первому живому
player-актору — `playerDist = dist(pos, origin)`, `losBlocked = segmentBlocked(world.obstacles,
origin, pos, 0)`, `playerDisabled = speedMultiplier(actor) === 0`; нет игрока → dist 0; копии
массивов/объектов памяти, копия плана.

**Интенты** (`evaluateIntents(sit)`; `AiIntentId = 'engage'|'zone'|'summon'|'exploit'|'hook'|'ultimate'`,
`clamp01`):
- `engage = clamp01(1 − (d − 3) / 6)` — 1 при d≤3, 0 при d≥9;
- `zone = clamp01((d − 5) / 8)` — 0 при d≤5, 1 при d≥13;
- `summon = adds === 0 ? 0.9 : 0`;
- `exploit = playerDisabled ? 1 : 0`;
- `hook = (!losBlocked && d > 4 && d <= 16) ? 0.8 : 0` (`AI_HOOK_MIN_DIST = 4` — сразу за пределами мили-досягаемости: босс наказывает отход);
- `ultimate = phase === 'phase_3' ? 0.7 : 0`.
Возврат — только интенты со score > 0.

**Скоринг** `scorePattern(pattern, sit, opts: {ignoreCooldown?, profile?, intents?})`:
1. если не ignoreCooldown и `onCooldown(pattern, sit)` → 0. `onCooldown`: `cd = ai.cooldownMs ?? 0`;
   `last = lastCastAtMs[id]`; `last !== undefined && timeMs − last < cd`.
2. `score = (ai.weight ?? 1) * rangeScore(ai.range, d)`. `rangeScore`: нет range → 1; внутри
   [min,max] → 1; вне — линейный спад `max(0, 1 − gap / max(1, граница))`.
3. `farAt = ai.farAt ?? ai.range?.max ?? 10`; если farBonus задан и d > farAt → `+farBonus`.
   `closeAt = ai.closeAt ?? ai.range?.min ?? 4`; если closeBonus задан и d < closeAt → `+closeBonus`.
4. `addsAt = ai.addsAt ?? 1`; если addsPenalty задан и adds ≥ addsAt → `+addsPenalty` (штраф отрицательный).
5. Интенты (только profile 'full' и если у паттерна есть ai.intents): для каждого интента из
   `opts.intents ?? evaluateIntents(sit)`: `score += intent.score * (ai.intents[intent.id] ?? 0)`
   (только при наличии аффинити).
6. Анти-спам: если `recentPatternIds.includes(id)` → `score *= 0.35`.
7. Немедленный повтор: `lastPatternId === id && ai.allowRepeat !== true` → `score *= 0.05`.
8. Новизна: если score > 0: `skipped = min(castsSince[id] ?? 0, 6)`; `score *= 1 + 0.12 * skipped`.
9. Pull-feasibility: если score > 0 и `pattern.pull`: `canCatch = d <= pull.maxRange + 1e-9 &&
   !(pull.requireLineOfSight !== false && losBlocked)`; если нельзя поймать → `score *= 0.05`
   (хук не бросают в стену/за пределы досягаемости).
10. Джиттер: если score > 0: `j = (patternHash(id) + sit.jitter) % 1`; `score *= 0.85 + 0.3*j`.
    `patternHash` — FNV-1a (offset 2166136261, prime 16777619, Math.imul), результат
    `((h >>> 0) % 100000) / 100000` — детерминированный «шум» на паттерн.

**Цепочки** `resolveFollowUp(sit, _lookup?)`: план p; null → null;
`p.expiresAtMs !== null && sit.timeMs > p.expiresAtMs` → null (просрочен);
`p.expiresAtMs === null && sit.castsTotal !== p.armedAtCast` → null (decision-scoped план обязан
сработать на СЛЕДУЮЩЕМ решении);
`p.onlyIfPulled && !(sit.pulledLastCast && sit.lastPatternId === p.fromPatternId)` → null;
`p.onlyIfFrozen && !(sit.playerDisabled || sit.frozenSinceLastCast || p.sawFrozen)` → null;
иначе вернуть p.

Для `A.ai.followUp = {patternId: 'B', next: {patternId: 'C'}}` A армирует только B;
B получает pending `next: C`, но C не активен. Когда B выбран через `viaChain`, контроллер
снимает B и вызывает `rememberCast` для B с `opts.chain = C`; только тогда C получает
свой decision-scope/TTL. Так поддерживаются явные многошаговые тактические цепочки,
но это ещё не open-ended tactical planner, group coordination или adaptive behavior.

**`choosePattern(candidates, sit, {profile='full', lookup?}): AiDecision | null`**:
- пусто → null;
- **один кандидат → РАННИЙ ВОЗВРАТ `{pattern, score:1, ranked:[{id, score:1}]}`** (без цепочек/
  интентов! — важно: цепочка не сработает, если в фазе остался 1 паттерн);
- полный профиль: `fu = resolveFollowUp(sit, lookup)`; если план найден, он В candidates и НЕ на
  кд → `{pattern: planned, score: scorePattern(planned, sit, {profile, ignoreCooldown:true}),
  ranked: [{id: planned.id, score}], viaChain: true}` (ranked — только запланированный);
- обычный скоринг: `intents = profile==='full' ? evaluateIntents(sit) : []`; `scored` все кандидаты;
  если НИ ОДИН не > 0 (всё на кд) → пересчитать с `ignoreCooldown: true` (score || 1e-6);
  сортировка по score desc, ничьи — по `id.localeCompare`; `best = scored[0]`;
- доминирующий интент (full): среди интентов с аффинити у выбранного паттерна — максимальный
  `intent.score * affinity`, если > 0 → `decision.intent = intentId`;
- `AiDecision {pattern, score, ranked: [{id,score}...], intent?, viaChain?}`.
`candidatesForPhase(defs, phase)` — фильтр по `p.phases.includes(phase)`.

**Замеренное поведение:** игрок близко → доминируют cleave/slam; далеко → charge/bolt/
hook; адды живы → adjutants не перекастовывается; nova ~раз в 22 с (кд); хук→cleave срабатывает на
каждом успешном подтягивании; уворачивающийся игрок не ловится; цепочка frost_totem→nova редкая
(нужна заморозка + готовая нова; ~1 раз в 2–3 минуты при стоянии в мили) — это НЕ баг. Один бой
≈26 с, 7–10 кастов. Последовательность решений при одном сиде идентична.

### 5.9 `summons.ts` — миньоны / деплои / хазарды
`SummonKind = 'minion'|'deployable'|'hazard'`;
`SummonInstance {id, kind, ownerId, spawnedAtMs, nextPulseAtMs, expiresAtMs: number|null,
infiniteLifetime?: boolean, pulses}`;
`SummonRegistry {byId: Map}` (в `world.summons`, module augmentation);
`ensureSummonRegistry(world)`; `summonBehaviorOf(def)` → `{effectRange: sb.effectRange ?? def.radius, ...sb}`.

`spawnSummons(world, defs, pipeline, origin, ownerId, specs): string[]`:
для каждого spec: def из `defs.actors.tryGet` (нет → пропуск); `kind` = minion/deployable/иначе hazard;
`radius = spec.radius ?? 5`, `jitter = spec.jitter ?? 1.5`; `baseAngle = rng.range(0, 2π)` (один ролл
на spec); для i в 0..count−1: угол `placement==='random' ? rng.range(0,2π) : baseAngle + i/count*2π +
rng.range(−0.35, 0.35)`; `r = radius + rng.range(−jitter, jitter)`; позиция от origin; **событие**
`minionSpawn/deployablePlace/hazardArm` через пайплайн; результат не spawn → пропуск; материализация:
если актёра ещё нет — `createActor({id: res.spawnedId, def, pos: res.pos})`, `world.actors.set(...)`
(напрямую, не addActor), запись в реестр:
`spawnedAtMs = now`, `nextPulseAtMs = now + (kind==='hazard' ? armMs ?? 600 : pulseMs ?? 800)`,
`expiresAtMs` = owner-scoped `null` for minions without a lifespan; for hazards/deployables,
`null` only when the effective `infiniteLifetime` choice is true, otherwise
`now + (hazard ? armMs ?? 600 : 0) + (lifespanMs ?? 6000)`. The per-instance choice is saved
so a ring's infinite lifetime survives JSON restoration without affecting other spawns.
`pulses = 0`.

`tickSummons(world, defs, pipeline, dtMs)` (порядок по копии `[...byId.values()]`):
нет реестра/пусто → return; для каждого инстанса: актёра нет → `summonRemove(missingActor)`;
владелец мёртв/пропал → `summonRemove(ownerDead)`; актёр мёртв → `summonRemove(dead)`;
`expiresAtMs !== null && now >= expiresAtMs` → `summonRemove(expired)`; def не найден →
`summonRemove(definitionMissing)`; `b = summonBehaviorOf(def)`. Old null-lifetime ground records
are migrated to the finite default unless their saved instance or current definition explicitly
opts into infinite presence.
- **minion**: восприятие общее (`perception.ts`): видит игрока сам (LOS по стенам) →
  `recordSighting` для всех + цель = живой игрок; не видит → цель = последняя общая позиция
  (`memoryMs` из `summonBehavior`, дефолт 6000 мс), протухла → стоит. Руление: прямая линия
  при чистой видимости, иначе направление **flow field** (`flowfield.ts`: один инкрементный BFS
  на всех, O(1) лукап; поле обслуживается один раз за `tickSummons`), A* `navigationPoint` —
  фолбэк без готового поля. `reach = actor.radius + target.radius + (b.effectRange ??
  actor.radius)`; шаг со скоростью `actor.speed * speedMultiplier(actor)`; facing/vel — по заголовку;
  `actor.pos = resolveMove(world, actor, pos + u*step)` (стены/границы/акторы блокируют как у игрока);
  если `d <= reach && now >=
  nextPulseAtMs && b.abilityId` → `damageEvent` (источник = актор-миньон) через пайплайн;
  `nextPulseAtMs = now + (b.attackEveryMs ?? b.pulseMs ?? 800)`; `pulses += 1`.
- **hazard / deployable**: если `now >= nextPulseAtMs`: `range = b.effectRange ?? actor.radius`;
  для каждого живого player-актора с `dist(actor.pos, target.pos) <= range + target.radius`:
  если `b.abilityId` → `damageEvent`; если `b.statusId` → `statusApplyEvent({sourceId: actor.id,
  targetId, statusId, abilityId: b.abilityId})`; затем `pulses += 1`, `nextPulseAtMs = now + (b.pulseMs ?? 800)`.

`removeSummon` (внутр.) resolves `summonRemove` through the combat pipeline; `apply` marks the
actor dead, deletes it from `world.actors`, and deletes its registry entry.
`clearSummons(world, pipeline, ownerId?)` removes all matching summons through that same event path.

### 5.10 `sim/index.ts`
Реэкспорт: `actor`, `world`, `input`, `abilities`, `dodge`, `collision`, `simulation`, `boss` + `../core/status.js`.
**НЕ реэкспортируются**: `ai.ts`, `pulls.ts`, `summons.ts` — импортировать напрямую
(`../sim/ai.js` и т.д.). Так сделано намеренно (модули добавлялись позже); при рефакторинге можно
включить, но тесты/импорты уже написаны от прямых путей.

---

## 6. Адаптеры ввода (`engine/adapters`)

**`input-keyboard.ts`** — `class KeyboardInputAdapter`:
`constructor({actorId, mapping?, actionKeys?: Record<key, abilityId>, dodgeKey?})`;
`onKeyDown(key): string[]` (добавляет ключ; возвращает `[abilityId]` для хоткея);
`onKeyUp(key)`; `currentCommand(): InputCommand` (через `commandFromKeys`, одиночный
`dodge: true` для `dodgeKey`); `consumeDodge()`; `clear()`;
`attach(target): () => void` (вешает keydown/keyup на window/document, возвращает detach).
Боевых формул нет; браузер передаёт `dodgeKey: ' '`.

**`input-touch.ts`** — `createTouchControls({actorId}) → TouchControls {enabled, currentCommand(),
onTap(cb), onDodge(cb), destroy()}`; `isTouchDevice()`; `STICK_RADIUS = 48` px.
Нет DOM или нет тача → `enabled:false` с пустыми командами. Иначе создаёт два fixed-элемента
стика (база 120px, кноб 52px, z-index 30/31, pointerEvents none) и отдельную кнопку
**DODGE внизу справа** (z-index 32). Стик активируется pointerdown в
«зоне стика»: **x ≤ 55% ширины экрана и y ≥ 25% высоты**; игнорирует pointerdown по `#overlay`.
Один указатель стика (pointerId). Вектор = clamp(смещение / 48) → moveX/moveY в [−1,1]. `pointerup`
с перемещением < 6 px — это «тап» → вызывает `onTap`-колбэки (используется для рестарта после
смерти/победы). Кнопка DODGE вызывает `onDodge`; направление берётся из текущего стика.
Кнопок атаки НЕТ; других активных ability-контролов нет.

---

## 7. LEGACY контент — `game/content/field.ts` (старая field/boss модель)

### 7.1 Поле и игрок
- `FIELD_ARENA = {minX:-50, minY:-50, maxX:50, maxY:50}` (100×100; Y вниз, как экран).
- `FIELD_PLAYER`: `{id:'hero', kind:'player', team:'player', maxHp:100, radius:0.5, speed:6}`.
- `FIELD_PLAYER_START = {x:0, y:8}`.
- `FIELD_PLAYER_ATTACK_RANGE = 1.7` — добавка к сумме радиусов: достижимость =
  `1.7 + r_player + r_target`.

### 7.2 Тестовые зоны (`FIELD_ZONES`; rect — ЦЕНТР + размер, проверка `inRect(x,y,r) =
|x−r.x|≤w/2 && |y−r.y|≤h/2`)
| id | label | center (x,y) | w×h | kind |
|---|---|---|---|---|
| main | Main square | (−4, 0) | 18×12 | ideas |
| chill | Chill field (slow) | (−30, 28) | 26×18 | status `chilled`, applyEveryMs 700 |
| burn | Burn field (DoT) | (−30, −28) | 26×18 | status `burning`, applyEveryMs 700 |
| dummies | Dummies range | (0, −30) | 24×12 | dummies |
| ideasA | Ideas A | (28, 28) | 24×18 | ideas |
| ideasB | Ideas B | (−28, −6) | 24×18 | ideas |

### 7.3 Манекены
`FIELD_DUMMY = {id:'dummy', kind:'enemy', team:'enemy', maxHp:60, radius:0.6, speed:0}`;
`FIELD_DUMMY_POSITIONS`: x = −9, −5.4, −1.8, 1.8, 5.4, 9; все при y = −30; id `dummy_0..dummy_5`.

### 7.4 Двор босса
```
BOSS_COURT = { center: {x: 33.6, y: 0}, w: 31.2, h: 24, wall: 0.6, doorHalf: 2 }
```
Геометрия: x0 = 18.0, x1 = 49.2, y0 = −12.0, y1 = 12.0; `bossCourtObstacles()` (толщина стены
WALL=0.6, полстены 0.3):
- `wall_n`: x 17.7..49.5, y −12.3..−11.7
- `wall_s`: x 17.7..49.5, y 11.7..12.3
- `wall_e`: x 48.9..49.5, y −12.3..12.3
- `wall_w_top`: x 17.7..18.3, y −12.3..−2.0
- `wall_w_bot`: x 17.7..18.3, y 2.0..12.3   (дверь: y ∈ (−2, 2))
- Колонны (P = 1.2, px = cx − 6 = 27.6, py = 7):
  `pillar_n`: x 26.4..28.8, y −8.2..−5.8; `pillar_s`: x 26.4..28.8, y 5.8..8.2.
  Колонны блокируют движение, hook pull/AI и opt-in boss damage (`bolt_hit`, `hook_hit`, Q9).
- `BOSS_TRIGGER = {center:{33.6,0}, halfW: 31.2/2 − 0.6 = 15.0, halfH: 24/2 − 0.6 = 11.4}`;
  `isInBossCourt(x,y) = |x−33.6| ≤ 15.0 && |y| ≤ 11.4`.

### 7.5 Босс, призывы, статусы, абилки
- `FIELD_BOSS = {id:'warden', kind:'boss', team:'enemy', maxHp:1600, radius:1.3, speed:0, phase:'phase_1'}`;
  `FIELD_BOSS_POS = {33.6, 0}`. (1600 hp выбрано, чтобы бой длился ~26 с и фазы 2–3 реально играли;
  400 hp умирало за ~5 с до фазы 2, не доходя до призывов фазы 2.)
- `FIELD_ADJUTANT = {id:'adjutant', kind:'minion', team:'enemy', maxHp:40, radius:0.55, speed:3.2,
  summonBehavior:{abilityId:'adjutant_hit', attackEveryMs:900, effectRange:0.35}}`
  (reach = 0.55 + r_player + 0.35).
- `FIELD_ACID_HAZARD = {id:'acid_pool', kind:'hazard', team:'enemy', maxHp:1, radius:0.5, speed:0,
  immuneTo:['physical','magical','holy','cursed','pure'],
  summonBehavior:{armMs:500, pulseMs:700, lifespanMs:5200, abilityId:'acid_hit', effectRange:2.4}}`
  (полностью иммунен → не убивается).
- `FIELD_TOTEM = {id:'frost_totem', kind:'deployable', team:'enemy', maxHp:30, radius:0.6, speed:0,
  summonBehavior:{pulseMs:900, lifespanMs:6000, statusId:'chilled', effectRange:4.5}}` (убиваемый).
- `FIELD_SPIKE_TRAP` (Q6): hazard с `armMs:1000`, `pulseMs:600`, `lifespanMs:900`,
  `abilityId:'spike_hit'` и `knockback:{distance:2.6, durationMs:240}`.
- `FIELD_LAVA_POOL` (Q5): hazard с `pulseMs:800`, `abilityId:'lava_hit'` и `effectRange:2.2`;
  `FIELD_LAVA_SPEC` размещает кольцо вокруг безопасного прямоугольника phase_3 и задаёт
  `infiniteLifetime:true` только для этого spawn; обычный/debug lava использует finite default.
- `FIELD_STATUSES`:
  - `chilled`: slow, 2500 мс, `modifiers:{speedMult:0.85}, perStack:true, stunAtStacks:5,
    freezeStatusId:'frozen'` (1 стак ×0.85, 2 → 0.70, 3 → 0.55 …; 5-й стак съедается и даёт frozen);
  - `frozen`: stun, 1200 мс, `speedMult:0`;
  - `burning`: burn, 3000 мс, `tick:{everyMs:1000, amount:2, damageType:'magical'}` (DoT масштабируется
    стаками: amount × stacks);
  - `adrenaline`: buff, 2000 мс, `modifiers:{speedMult:1.3}` (perfect dodge, Q8).
- `FIELD_ABILITIES` (16): `slash` 25 physical cd 350; `slam_hit` 12 physical; `slam_mid_hit` 16 physical;
  `slam_far_hit` 20 physical; `cleave_hit` 15 physical; `charge_hit` 18 physical; `ring_hit` 14 physical;
  `bolt_hit` 10 magical lightning с `requireLineOfSight:true`; `cross_hit` 14 physical;
  `hook_hit` 6 physical с `requireLineOfSight:true`; `adjutant_hit` 6 physical;
  `acid_hit` 5 magical fire; `spike_hit` 8 physical; `lava_hit` 5 magical fire;
  `spin_tick` 6 physical; `annihilation` pure 0 (только атрибуция для execute).

### 7.6 Паттерны босса (`FIELD_PATTERNS`, 15 шт.; формы смотрят в +x до поворота)
Константа `ENRAGE_RADIUS = 17.5` (~97% досягаемой площади двора). Ниже `t/a/r` = telegraphMs /
activeMs / recoveryMs.

1. **slam** — phases 1/2/3; ai `{weight 1.15, range 0..10, closeBonus 0.3, closeAt 6, cd 6000,
   intents {engage 0.5, exploit 0.4}}`; r 1600; **3 бита** (танец позиций, красный И зелёный
   показываются одновременно, цвета меняются между волнами):
   - в1: t 1100, a 140, danger `circle r 4.2`, safe `[ring 4.2–19.0]`, `slam_hit`,
     hint «SLAM — red is CLOSE: step out!» (красное — внутренний круг → выйти наружу);
   - в2: t 1200, a 140, danger `ring 8.5–19.0`, safe `[circle 8.5]`, `slam_mid_hit`,
     «SLAM — red is FAR: come close!»;
   - в3: t 1300, a 140, danger `ring 4.2–8.5`, safe `[circle 4.2, ring 8.5–19.0]`, `slam_far_hit`,
     «SLAM — red band: hug the boss or run far!».
2. **cleave** — phases 1/2/3; ai `{weight 1.1, range 0..6.5, closeBonus 0.5, closeAt 5, cd 4000,
   intents {engage 0.9, exploit 1.0}}`; t 1300, a 150, r 1400; danger `cone radius 6.5 angleDeg 90`;
   `aimAtPlayer`; `cleave_hit`; hint «CLEAVE — get behind the boss!».
3. **charge** — phases 1/2/3; ai `{weight 1.0, range 5..14, farBonus 0.6, farAt 8, cd 5000,
   intents {zone 0.8}}`; t 1400, a 150, r 1600; danger `line 16×2.6`; aim; `charge_hit`.
   Во время telegraph спавнятся два `spike_trap` (`placement:'forward'`) и два `tempWalls`
   (`ttlMs:1900`); hint «CHARGE — sidestep the corridor, mind the spikes!». Это Q6.
4. **quake** — phases 1/2/3; ai `{weight 1.0, range 3.5..9, cd 5000, intents {engage 0.3, zone 0.4}}`;
   t 1500, a 150, r 1500; danger `ring 3.2–7.2`; `ring_hit`; «QUAKE — stay in the hole or run far!».
5. **bolt** — phases 1/2/3; **фон** (`parallel: true`); ai `{weight 1.0, range 6..16, farBonus 0.5,
   farAt 9, cd 9000, intents {zone 0.8}}`; t 1600, a 150, r 1300; danger `aabb w16 h3 offset (8,0)`;
   aim; `bolt_hit`;
   «BOLT — get off the lane!».
6. **hook** — phases 1/2/3; t 900, a 150, r 1300; danger `line 24×2`; aim + трекинг с локом
   (`aimTrackLockMs 300`); `pull {maxRange 24, requireLineOfSight true, pullMs 650, stopDistance 3.4}`;
   `hook_hit` с `requireLineOfSight:true`; ai `{weight 1.05, range 4..26, farBonus 0.8, farAt 16,
   cd 5000, intents {hook 1.4, zone 0.35}, followUp {patternId:'cleave', onlyIfPulled:true,
  next:{patternId:'quake', onlyIfFrozen:true, ttlMs:4000}}}`; hint
   «HOOK — dodge the line or hide behind a pillar!». Цепочка: успешное подтягивание → cleave
   (decision-scoped план: сработает на следующем же решении, если cleave не на кд и legal фазой).
   LOS проверяется и для pull, и для ordinary damage (Q9).
7. **cross** — phases 1/2/3; ai `{weight 1.05, farBonus 0.2, farAt 12, cd 7000,
   intents {zone 0.3, engage 0.2}}`; r 1500; **4 бита** по t 700, a 130: `cross 32×2.6`
   (1-й и 3-й rotationDeg 0 = «+», hint «CROSS + — dodge to a diagonal corner!»; 2-й и 4-й
   rotationDeg 45 = «X», hint «CROSS X — dodge along the axes!»); ability `cross_hit`.
   Форма — чистые данные: тот же паттерн можно дать элитному мобу.
8. **spin_bar_cw** — phases 2/3; ai `{weight 1.0, cd 7000, intents {zone 0.45}}`; t 1200,
   activeMs 3200, `randomActiveMs {2400..4000}`, r 900, `damageTickMs 400`, `spinDuring:'active'`,
   danger `bar 32×2.6 spinDegPerSec +40`, `spin_tick`; «SPIN BAR (CW) — it charges, then sweeps!».
9. **spin_bar_ccw** — то же, `spinDegPerSec −40`.
10. **spin_cross_cw** — phases 2/3; t 1300, active 3600, random `{2800..4400}`, r 900, tick 400,
    `cross 32×2.6 spin +25`, cd 8000.
11. **spin_cross_ccw** — то же, `spin −25`.
    (Спин-зоны: при зарядке стоят НЕПОДВИЖНО и «наливаются», затем вращаются и бьют персистентно
    каждые 400 мс; длительность активного окна — случайная вокруг медианы 3200/3600.)
12. **adjutants** — phases 2/3; ai `{weight 1.0, range 0..9, addsPenalty −1.2, addsAt 1, cd 9000,
    intents {summon 1.5}}`; t 1200, a 150, r 1200; danger `circle 2.6` (круг призыва);
    `summon [{defId:'adjutant', count:2, radius:4.5, jitter:1.2}]`; `ring_hit`;
    «ADJUTANTS — adds are coming!».
13. **acid_trail** — phases 2/3; ai `{weight 1.0, range 4..14, addsPenalty −0.5, addsAt 2, cd 6000,
    intents {summon 0.6, zone 0.5}}`; t 1300, a 150, r 1300; danger `line 16×2.6`; aim;
    `summon [{acid_pool ×1, radius 5.5, jitter 0.4}, {acid_pool ×1, radius 8.5, jitter 0.4}]`;
    `charge_hit`; «ACID TRAIL — pools will burn the lane!».
14. **frost_totem** — phases 3; ai `{weight 1.15, range 0..9, addsPenalty −0.6, addsAt 1, cd 9000,
    intents {summon 0.8, exploit 0.5},
    followUp {patternId:'nova', onlyIfFrozen:true, ttlMs:12000}}`; t 1400, a 150, r 1400;
    danger `ring 2.2–6.5`; `summon [{frost_totem ×1, radius 3.2, jitter 0.5, placement:'ring'}]`;
    `ring_hit`; «FROST TOTEM — break it or keep away!». Цепочка: если chill-стаки заморозили игрока,
    в течение 12 с готовится nova (3 с телеграф всё ещё даёт шанс оттаять и добежать).
15. **nova** (enrage) — phases 3; ai `{weight 1.3, cd 22000, intents {ultimate 1.4}}`; t 3000,
    a 200, r 2000; danger `circle 17.5`; `safeSpawn {radius 2.0, minDist 2.6, maxDist 4.4,
    bounds {w: 30.0, h: 22.8}}` (случайный зелёный круг рядом с игроком, внутри enrage∩достижимого);
    `invulnerableWhileCasting: true`; `execution: true`; `annihilation` (pure 0);
    «ENRAGE — run to the GREEN circle!».

### 7.7 Фазы и темп
```ts
FIELD_PHASE_TRIGGERS = [ {hpBelow: 0.6, to: 'phase_2'}, {hpBelow: 0.3, to: 'phase_3'} ];
FIELD_RECOVERY_SCALE  = { phase_3: 0.6 };   // recovery всех паттернов ×0.6 в 3-й фазе
```
phase_1: aimed-касты и AoE (slam, cleave, charge, quake, hook, cross); фон: bolt;
phase_2: main + спины и призывы (spin_bar_*, spin_cross_*, adjutants); фон + acid_trail;
phase_3: main + enrage (nova) и ускорение смены паттернов; фон + frost_totem.
Параллельные угрозы включены в поле (`parallelThreats: true`): bolt/acid_trail/frost_totem
кастуются в фоновом слоте параллельно main-касту (кулдауны AI: bolt 9 с, acid_trail 6 с,
frost_totem 9 с); `field-view` рисует телеграфы обоих слотов, подсказка — main-каста (фоновая —
только если у main нет своей), в HUD-строке боя: `· bg <patternId>`.
`FIELD_PHASE_TRANSITION_MS = 1200`: при каждом переходе босс на 1.2 с неуязвим, активные
статусы снимаются через `statusRemove`, отложенные AI-цепочки сбрасываются, новые атаки не
начинаются; `field-view` показывает голубой цвет босса, подсказку
«PHASE SHIFT — boss invulnerable!» и строку `· phase shift` в HUD.

---

## 8. Игровой слой (`game/`)

### 8.1 LEGACY `field.ts` — сессия старой карты (без DOM; гоняется в Node-тестах)
`FieldSession {defs, world, pipe, sim, player, targets: Actor[] (манекены+босс), boss, ctl:
BossController, zones, zoneTimers: number[], attackCooldownMs,
fight:{armed, justReset, modifierId, modifierLabel, lavaLaid}, dodge:{wasInDanger},
flags:{playerDead, bossDead, won}}`.

`createField()`:
1. `defs = createDefinitionSet()`; регистрирует FIELD_STATUSES→statuses, FIELD_ABILITIES→abilities,
   actors: FIELD_PLAYER, FIELD_DUMMY, FIELD_BOSS, все FIELD_SUMMONS; FIELD_PATTERNS→bossPatterns;
   `validateReferences()` — ошибки → `throw new Error('field definitions invalid: ...')`.
2. `world = createWorld({seed: 20261230, bounds: FIELD_ARENA, obstacles: bossCourtObstacles()})`.
3. Актёры: `player` в `FIELD_PLAYER_START`; манекены `dummy_i`; `boss` в `FIELD_BOSS_POS`;
   `targets = манекены + [boss]`.
4. `modifier = rollArenaModifier(createRNG(20261230 ^ 0x5eed))`; `pipe =
   createCombatPipeline({definitions: defs, damageMultiplier})`, где элементный multiplier берётся
   из `modifier.elementMultipliers`; `ensureSummonRegistry(world)`; `sim = createSimulation(world, pipe)`;
   `ctl = createBossController(world, {bossId:'boss', defs, phaseTriggers: FIELD_PHASE_TRIGGERS,
   phaseTransitionMs: FIELD_PHASE_TRANSITION_MS, parallelThreats:true,
   echoEverySecondCast:modifier?.echo === true, recoveryScaleByPhase:FIELD_RECOVERY_SCALE})`.
   Если `modifier.slippery`, включается `world.slippery`.
5. `zoneTimers` — нули по числу зон; `fight {armed:false, justReset:false, modifierId, modifierLabel,
   lavaLaid:false}`; `dodge {wasInDanger:false}`; флаги false.

`tickZones(s, dtMs)`: только зоны `kind==='status'`; `inside = inRect(player.pos, z.rect)`;
`zoneTimers[i] = max(0, timer − dtMs)`; если inside && timer ≤ 0 → `statusApplyEvent({sourceId:
z.id, targetId:'player', statusId, abilityId: z.id})` через пайплайн; `timer = z.applyEveryMs ?? 700`.

`autoAttack(s): boolean`: `syncSlashAutoCastCooldown` respects the ability cooldown; затем выбирается
ближайшая цель из `s.targets` (+ при armed — актёры саммонов из `world.summons.byId`). Пропускаются
мёртвые цели и спящий босс (`!armed`). Условие: `dist ≤ FIELD_PLAYER_ATTACK_RANGE + player.radius +
t.radius`. Нет цели → false; иначе `autoCastSlash` активирует `slash` через ability runtime и
обновляет `attackCooldownMs`.

`tickTrigger(s)`: `justReset = false`; босс мёртв → return; `inside = isInBossCourt(player.pos)`.
inside && !armed → `armed = true`. `!inside && armed` → leash: `armed = false; justReset = true;
resetBossFight(world, ctl, pipe)` (босс спит, hp восстановлен, саммоны и пуллы сняты).

**`stepField(s, commands)`** — точный порядок:
1. `enqueueCommands(s.sim, commands)`; `stepFixed(s.sim, FIXED_STEP_MS)` (время, движение, DoT-тики);
2. `tickPulls` и `tickKnockbacks` после шага движения: форсированное перемещение проигрывает вводу,
   стены останавливают его через `resolveMove`;
3. `attackCooldownMs > 0` → `−= FIXED_STEP_MS`;
4. если игрок жив: `tickZones`; `tickTrigger`; `autoAttack`; `tickPerfectDodge` до/после `tickBoss`
   в зависимости от активного dodge; при `armed && isAlive(boss)` → `tickBoss`;
5. на phase_3 один раз спавнится `FIELD_LAVA_SPEC` и ставится `fight.lavaLaid=true`; при armed →
   `tickSummons`; флаги: `playerDead = !isAlive(player)`, `bossDead = !isAlive(boss)`,
   `won = bossDead && !playerDead`.
Реэкспорт `bossStage`.

### 8.2 `view-state.ts`
```ts
ViewZone { shape: ZoneShape; offset?: {x,y}; color: 'danger'|'safe'|'status-slow'|'status-burn'|'ideas'|'link';
  label?: string; radius: number (для кругов — отображаемый радиус; иначе 0);
  scale?: number (рост не-круговых форм); outline?: boolean (default true); opacity: number }
ViewActor { id; kind: 'player'|'boss'|'elite'|'dummy'|'minion'|'hazard'|'deployable'; x; y; half (полуразмер); color: number (hex); alive; name?: string; hp?: number; maxHp?: number; parts?: EnemyPartDef[]; pulse? }
ViewWall  { minX; minY; maxX; maxY }
ViewState { arena: {w,h}; focus: {x,y}; focusRect?: {x,y,w,h}; timeMs; actors; zones; walls;
  hud: { title; lines: [string,string][]; msg } }
```

Optional `name`/`hp`/`maxHp` fields are presentation metadata for ordinary enemies/dummies,
elites and bosses; player and summon view actors leave them absent. `game/actor-label.ts` owns display
names and screen-space plate placement, not gameplay state.

`EnemyPartDef` — data-only primitive: `id`, `shape: 'box'|'sphere'|'cylinder'|'cone'`,
`offset`/`size` (x/y ground plane, z height), hex `color`, optional `rotationYDeg`.
`ActorDef.assembly` holds the serializable assembly; `createEnemyAssembly` validates/clones
content data, and view adapters clone its parts into `ViewActor.parts`. Optional
`assembly.skeletonId` and `part.socketId` reference the data-only skeleton registry;
`resolveEnemyAssemblyPose` computes static socket transforms without mutating content.
`game/assembly-view.ts` is shared by both view adapters; resolved parts are consumed by
the existing primitive renderers. Animated rigs and external models remain unimplemented;
Q10 elite content uses the existing primitive/controller path and is not a skeleton AI model.
`Actor` itself remains gameplay-only.

### 8.3 `field-view.ts` — `fieldView(s) → ViewState` (вся «нечёткая» геометрия тут)
Помощники: `rotate(v, deg)`; `toViewZone(zone, origin, aimDeg, growth, color, opacity, outline=true,
elapsedMs=0)`:
- `totalRot = zoneRotationAt(zone, elapsedMs, aimDeg)`; `g = clamp(growth, 0.05, 1)`;
  `grownLocal = rotate(offset * g, totalRot)`; `worldCenter = origin + grownLocal`;
- `circle`: `{shape:{circle, radius: full}, offset: worldCenter, radius: max(0.35, full*g), outline, opacity}`;
- `ring`: `outer = inner + (outer − inner) * g`; `{shape:{ring, innerRadius, outerRadius: outer, rotationDeg: totalRot}, offset: worldCenter, radius:0, ...}`
  (дырка остаётся, наливка растёт радиально);
- прочие: `{shape: {...zone, offset: undefined, rotationDeg: totalRot}, offset: worldCenter, radius:0, scale: g, outline, opacity}`.

Ground-effect actors are converted by `game/ground-zone-view.ts` into floor `ViewZone`s instead
of collision cubes. They remain in combat target pools; only solid-body collision and presentation
change. Dead effect records are not rendered.

Актёры (порядок важен): `player` (id 'player', half 0.5, color 0x3b82f6); манекены (`kind:'dummy'`,
half = radius, 0x94a3b8); саммоны (`kind` = minion/hazard/deployable; цвета 0xf97316 / 0x84cc16 /
0x38bdf8; half = radius); босс последним (`kind:'boss'`, half = radius), цвет: спит 0x6d5a8f;
`invulnerable` 0xfbbf24 (золотой — кастует, неуязвим); recovery 0x22c55e; active 0xef4444;
иначе (telegraph/idle) 0xa855f7.

Зоны:
1. Статические поля: каждая из `s.zones` → aabb `{w: rect.w, h: rect.h}` c offset (rect.x, rect.y);
   chilled → `status-slow` α0.16; другой статус → `status-burn` α0.16; ideas → `ideas` α0.12;
   dummies → `ideas` α0.10; label = z.label.
2. Атака — только если `s.fight.armed && s.ctl.attack`: pattern, beats, beat =
   beats[clamp(stageIndex)]. Если stage ∈ {telegraph, active}:
   - `progress = telegraph ? clamp01(stageElapsedMs / beat.telegraphMs) : 1`;
   - `elapsed = beatSpinElapsed(beat, stage, stageElapsedMs)`;
   - **след** (полный контур с первого кадра): для каждой `dangerAreas` вызывается
     `toViewZone(danger, origin, aimDeg, 1, 'danger', stage==='active' ? 0.28 : 0.08,
     outline=true, elapsed)`;
   - **наливка** (растёт с кастом): `growth = telegraph ? max(0.06, progress) : 1`;
     `opacity = telegraph ? 0.34 + 0.20*progress + 0.04*(0.5+0.5*sin(t/90)) : 0.62`;
     для каждой `dangerAreas` вызывается `toViewZone(danger, origin, aimDeg, growth, 'danger',
     opacity, outline=false, elapsed)`;
   - **safeSegments**: каждый safe segment рисуется как `toViewZone(safe, origin, aimDeg, 1,
     'safe', 0.3 + 0.08*sin(t/140), true, elapsed)`; `safeMode` описывает их игровое пересечение;
   - **spawnedSafe**: `toViewZone(safe, origin, 0, 1, 'safe', 0.34 + 0.08*sin(t/140), true, 0)` — БЕЗ
     aim-поворота и без elapsed (локальный фрейм origin).
   Если stage === 'recovery': круг на позиции босса `radius = boss.radius*2.4`, `color:'safe'`, α0.16
   (визуал окна наказания).
3. Тетеринг пуллов: для каждого `world.pulls` — линия от источника к цели: `line` с длиной len,
   `width 0.35`, `rotationDeg = atan2(dy,dx) в градусах`, offset = позиция источника, `color:'link'`,
   α0.8 (len < 0.05 — пропуск).
4. Стены: `world.obstacles` → ViewWall[].

HUD:
- title **«TEST FIELD»**;
- lines: `Dummies alive: «N / 6»`; `Boss: <fightLine> · <round(hp)> / <maxHp>` где fightLine:
  `'defeated'` если босс мёртв; `'engaged (phase_2)'` + `' · invulnerable'` если флаг +
  `' · adds N'` если саммонов > 0, когда armed; иначе `'dormant'`;
  `Player HP: round`; `Statuses: «chilled×2 frozen×1»` (remainingMs>0) или `'—'`;
  `AI: <patternId>[ · intent][ · chain]` (intent показывается, если задан и ≠ patternId), при
  dormant — `'—'`; `Zone: <label зоны под игроком>` или `'—'`.
- `msg`: telegraph → `beat.hint ?? pattern.hint ?? ''`; active → только у персистентных битов
  (`damageTickMs !== undefined`) — hint, иначе `''`; recovery → `'PUNISH WINDOW — attack!'`;
  босс спит → `''`.
- `focusRect`: при armed — `{x: 33.6, y: 0, w: 31.2 + 3.2, h: 24 + 3.2}` (margin m=1.6; на
  landscape камера фитит весь двор, чтобы зелёный круг энрейджа был виден, даже если он далеко
  от игрока; на portrait используется follow-камера);
- `arena: {w:100, h:100}`, `focus: player.pos`, `timeMs: world.timeMs`.

### 8.4 `debug-menu.ts` (DOM)
Кнопка-переключатель **«⚙ DEBUG»** (fixed справа сверху, z 59), панель `#debug-menu` (z 60,
ширина 260, тёмная). Секции: **Map** (`Restart field`), **Save / load** (`Save session`,
`Load session`), **Simulation** (`Pause / resume`, `Speed 1×/2×/4×/8×`),
**Camera** (`Distance` slider и `Reset camera`), **Teleport (player)** (кнопки из `getTeleports()`), **Test actions**
(`Apply chilled/burning/frozen` — через `statusApplyEvent` с sourceId 'debug';
`Damage self 25`; `Kill self` (99999 dmg); `Kill targets` (99999 по всем живым targets)).
Строка live: `paused: yes/no  speed: N×\nplayer: x, y  t: Xs` и `save: <KB|empty>`
(читает `getView()` и необязательный `getSaveStatus()`).
Кнопка «✕ close». Активные кнопки подсвечиваются `#2563eb`. API: `createDebugMenu(opts) →
{toggle(), refresh()}`; `opts` содержит restart/isPaused/setPaused/getSpeed/setSpeed/teleportTo/
getTeleports/applyTestStatus/applyTestDamage/killPlayer/killTargets/getView и необязательные
getCameraDistance/setCameraDistance/save/load/getSaveStatus.

### 8.5 `render/renderer3d.ts` (three.js, WebGL2; только ViewState)
Сцена: фон `0x0b0f1a`; `AmbientLight(0xffffff, 1.6)`; DirectionalLight в (6,12,4);
камера `PerspectiveCamera(50, aspect, 0.1, 200)` с базовым offset `(0,13,8.5)`; runtime default distance `0.9`, а far plane увеличивается при большом zoom.
Подложка (apron) `0x0e1424`; пол `MeshStandardMaterial 0x161b2c` (пересоздаётся под размер
арены); стены — `InstancedMesh` кубов `0x3b4661`, высота `wallHeight = 1.4`.
Legacy-актёры — один `InstancedMesh` кубов с per-instance цветом: высота `boss 1.6 | player 0.8 +
0.06*sin(t/180) | прочие 0.7 | мёртвые 0.08`; цвет мёртвых `0x475569`; масштаб `half*2` по X/Z,
позиция (x, h/2, y). `ViewActor.parts` рисуются отдельными instanced-пулами box/sphere/cylinder/cone
с per-instance цветом и локальными offset/size; пулы создаются лениво и не пересоздаются каждый кадр.
Пул зон:
- **круговой пул** (circle): fill `CircleGeometry(1,64)` + кольцо `RingGeometry(1,1.035,64)` +
  LineLoop из 96 сегментов; цвет/прозрачность из зоны; `group.scale.set(r,1,r)`; y-смещения:
  safe 0.05, danger 0.03, иначе 0; `renderOrder = zoneOrder(...)`.
- **freeform-пул** (все не-круги): кэш геометрий по `shapeKey` (fill + edge LineSegments);
  `rotation.y = −rotationDeg·π/180`; `scale (scl,1,scl)`; y: safe 0.05, danger с outline 0.011,
  danger-наливка 0.03, прочие 0.016.
Цвета: `danger 0xef4444, safe 0x22c55e, status-slow 0x38bdf8, status-burn 0xf97316, ideas 0x64748b,
link 0x93c5fd`. `zoneOrder`: link 40 > safe 30 > danger-наливка 20 > danger-контур 10 > прочие 0.
**Камера**: `FIT_LIMIT_W=24, FIT_LIMIT_H=16`; `portraitOut = min(3, max(1, 1.45/aspect))`.
Automatic fit остаётся baseline, а user distance отдельно масштабирует offset через
`cameraOffset(fitScale, distance)`; default `0.9`, clamp `0.35…3.0`.
- landscape + `focusRect` (бой/overview), кроме close follow → `fitScale = rectScale*portraitOut`,
  где `rectScale = max(1, w/18, h/12)`; central focus — `focusRect`;
- landscape, малая арена (≤24×16) без `focusRect` → `fitScale = arenaScale*portraitOut`, central focus `(0,0)`;
- portrait (включая `focusRect`) или большая карта без применимого fit → follow-камера с baseline
  `fitScale = 1.15*portraitOut` и центром на `view.focus` (игрок);
- close user zoom (`distance < 0.9`) всегда follows `view.focus`, поэтому близкий вид не обрезает
  сцену вокруг её центра. Position preserves the existing angle: `(focus.x, 13*fitScale*distance,
  focus.y + 8.5*fitScale*distance)`; far plane grows to avoid high-zoom clipping.
`resize()` читает window.innerWidth/Height, ставит `camera.aspect`; `render(view)` при изменении
arena/focusRect/focus пересчитывает камеру. API: `createRenderer3D(canvas, options?)` с
`resize/render/setCameraDistance/getCameraDistance/getCameraPosition/dispose`.

### 8.6 `render/renderer2d.ts` (alternate Canvas2D adapter; not used by main)
Тот же ViewState; палитра строковая (`'#ef4444'` и т.д.). Камера: rectFit → `scale = min(cssW/
(rect.w+1), cssH/(rect.h+1))`, центр rect; большая карта → `scale = min(cssW/34, cssH/30)`, оффсет
следует focus; малая → `scale = min(cssW/(arenaW+1), cssH/(arenaH+1))`, центр (0,0) (2D считает
арену центрированной на 0 — для поля 100×100 рисуется пол от −50). Порядок отрисовки: фон →
пол/рамка → стены → зоны (не-danger/safe → danger → safe; safe последними, чтобы оба цвета
читались) → акторы (legacy-квадраты; мёртвые 0.5 размера, α0.3, серый). `ViewActor.parts`
рисуются top-down primitive силуэтами с z-based painter order. Внутри `renderZone`: circle/ring/
aabb/cone/line/cross/bar с opacity, outline, label. `resize()` берёт последний arena.

### 8.7 `main.ts` (точка входа браузера)
**Активная версия** использует `createWorldSession`/`stepWorldSession`/`worldSessionView` и новую
multi-scene карту. Активная версия также использует `worldSessionToJSON`/`worldSessionFromJSON`
for `localStorage` save/load and calls `updateWorldChunks` after debug teleports. Ниже сохранено
описание legacy field-версии для истории; активные телепорты и HUD описаны в разделе
«Active multi-scene map».
- `showNotice(text, kind)` — баннер `#err` внизу; глобальные `error` и `unhandledrejection` тоже
  показываются; запуск `main()` в try/catch («Ошибка запуска: …»).
- Создание: `field = createField()`; `paused=false; simSpeed=1`; рендер — всегда
  `createRenderer3D(canvas, options?)`, включая touch-устройства. При ошибке инициализации WebGL
  внешний startup handler показывает «Ошибка запуска»; автоматического перехода в
  `createRenderer2D` нет.
- Ввод: `kb = new KeyboardInputAdapter({actorId:'player'})`, `touch = createTouchControls({actorId:
  'player'})`; `currentCommand()` складывает клавиатуру и стик (если enabled), длина клэмпится к 1.
- `hint.textContent`: тач — «Drag on the left — move (WASD works too). Attack is automatic. ⚙ debug /
  save / load.»; иначе «WASD / arrows — move. Attack is automatic. R — restart. F3/` — debug / save / load.».
  В активной multi-scene версии тот же адаптер создаётся с `dodgeKey: ' '`, а `touch.onDodge` ставит
  одиночный request; hint описывает Space и DODGE внизу справа.
- `applyView(view)`: HUD перерисовывается только при смене сигнатуры (title + lines) —
  `.hud` innerHTML; `#msg` текст; overlay: `won` → «VICTORY — boss defeated. Tap here / R to
  restart.»; `playerDead` → «YOU DIED — tap here / R to restart.»; иначе скрыт.
- `restart()`: `field = createField(); lastHud=''; paused=false`.
- `stepOnce(cmd)`: если paused или playerDead/won — не шагает (симуляция замирает).
- Телепорты (10): Main square (0,8); Chill field (−30,28); Burn field (−30,−28); Dummies (0,−27);
  Boss door (33.6−15.6−1.5=16.5, 0); Boss court (33.6−8=25.6, 0); Court corner (33.6+9.5, 5);
  Ideas A (28,28); Ideas B (−28,−6); Far corner (44,44).
- Debug: `createDebugMenu({...})` с колбэками: teleport → `field.player.pos = {x,y}`; статусы/урон/
  убийства — через `field.pipe.resolveEvent` (sourceId 'debug').
- **Цикл** (`requestAnimationFrame`): `acc += min(100, now−last) * simSpeed`; `maxSteps =
  30 * max(1, simSpeed)`; пока `acc ≥ FIXED_STEP_MS` и steps < maxSteps → шаг `stepOnce(currentCommand())`;
  после цикла `if (steps > 0 && acc > FIXED_STEP_MS) acc %= FIXED_STEP_MS`; затем `fieldView` →
  `applyView` → `renderer.render` → `debug.refresh()`; ошибки рендера — баннер «Ошибка рендера: …»
  и rethrow.
- Клавиши: `` ` ``/F3 → toggleDebug (preventDefault); `p`/`P` → пауза; `kb.onKeyDown`; `r`/`R` →
  restart. keyup → `kb.onKeyUp`. resize → `renderer.resize()`.
- Overlay: `pointerEvents='auto'`, pointerdown → restart; `touch.onTap` → restart если dead/won.
- `window.__pd = { get field(), restart }` — для консоли и Playwright-проверок.
- В конце `renderer.resize(); requestAnimationFrame(frame)`.

### 8.8 `index.html`
Минимальный каркас: `meta viewport (user-scalable=no)`, стили (body #0b0f1a; `#game` fullscreen,
`touch-action:none`; `.hud` fixed top-left; `#msg` fixed снизу по центру (жёлтый, 17px bold);
`#overlay` fixed по центру (скрыт); `.hint` fixed снизу (12px)). Элементы: `<canvas id="game">`,
`.hud`, `#msg`, `#overlay`, `.hint#hint`, и **маркер** `<script src="./bundle.js"></script>` —
обязателен для `build-single.mjs`.

---

## 9. Сборка и сервер (`scripts/`)

- **`build-single.mjs`**: читает `game/index.html` и `game/bundle.js`; в JS экранирует
  `</script>` → `<\/script>` (regex, case-insensitive); заменяет маркер
  `<script src="./bundle.js"></script>` на `<script>\n…\n</script>` **через функцию-замену**
  (`html.replace(marker, () => ...)`), чтобы `$`-последовательности минифицированного JS не
  трактовались как шаблоны замены (старый баг вставлял HTML-фрагменты в скрипт); пишет
  `release/polydungeon.html`; лог с размером в KB. Маркер не найден → throw.
- **`serve.mjs`**: статический сервер без зависимостей; `root = process.cwd()`; `PORT =
  process.env.PORT || 4173`; `/` → `release/polydungeon.html`; MIME по расширению
  (html/js/map/css/png/svg); слушает `0.0.0.0`; 404 → «not found». Запускать из корня проекта.
- Выход сборки: `release/polydungeon.html` (749 364 байта ≈ 732 KB, один автономный файл).

---

## 10. Тесты

### 10.1 Юнит-тесты — `node --import tsx --test tests/unit/*.test.ts` (289)
| файл | тестов | что покрывает |
|---|---|---|
| `abilities.test.ts` | 13 | activation, targeting/range/AoE, opt-in LOS, timed casts, cooldowns, cancellation and effects |
| `assembly-render.test.ts` | 3 | data-only assembly rendering and name/HP plate regressions |
| `assembly.test.ts` | 5 | assembly validation, cloning and primitive construction |
| `core-foundation.test.ts` | 14 | RNG (сид/диапазоны/state round-trip), math, schema, Registry (валидатор/checkRefs), types (раздельные DamageType/Element, явный порядок фаз), события-фабрики, INACTIVE_PROPOSAL |
| `definitions.test.ts` | 12 | валидаторы status/ability/actor/pattern; nested followUp.next shape/cross-refs; createActor; компоненты; фаза босса; world add/get/remove/spawn-id; сериализация world |
| `combat.test.ts` | 30 | preview без мутаций; apply только по result; resolveEvent=preview+apply; attribution; noop; lethal clamp; иммунитет; pure bonus-vs-immune; mitigation hook; execution (валидный/escape/wrong phase/non-boss/no flag/недоступен в фазе/мёртвая цель/не автоматика); статусы (явность, element не накладывает, кап, неизвестный id); dotTick (collect→resolve, иммунитет, таймеры); spawn (чистый preview, индекс); bossAttack (гейт по фазе) |
| `status.test.ts` | 13 | apply/remove; slow ×0.5, stun 0; перемножение модификаторов; vulnerability/weakness; модификаторы в dotTick/counterattack; pure игнорит модификаторы; DoT × стаки; истечение; сериализация; collect/commit разделение; perStack slow 0.85/0.70/0.55; stunAtStacks→freeze; валидация freeze-ссылок |
| `simulation.test.ts` | 21 | fixed step детерминизм (побайтно); invalid dt; deserialize-продолжение; pause/advance-пауза; restart тем же сидом; cadence 1 шаг/кадр; 16 мс кадры; clamp спайков; движение/диагональ/скорость; no intent → vel 0; bounds clamp; расталкивание; resolveMove чистота; spatial hash; commandFromKeys; normalizeCommand; keyboard adapter; ввод через симуляцию; stepWithInputs; DoT через пайплайн в шагах |
| `locomotion.test.ts` | 7 | validation/deep cloning; ground arrival/retarget; fly over static walls; input ownership and status speed; cast rooting; world and full-session JSON restore |
| `enemy-movement.test.ts` | 6 | nearest-player pursuit/contact; status/cast/root/zero-speed/minion ownership; wall navigation; field dormant/telegraph/leash; skeleton/manual pursuit; JSON continuation |
| `boss.test.ts` | 28 | §6.1 escape в safe-сегмент; §6.1b безопасность pattern-specific; §6.2 стояние в зоне = execution; §6.2b обычный паттерн — обычный урон; §6.3 punish window; §6.4a/b execute-контекст (не та фаза / inDangerZone=false); §6.5a/b/c/d переходы фаз (только следующая/отложен при атаке/hp-триггер отложен/ротация стадий без дублей); §6.6 окно смены фазы (неуязвимость/статусы/отложенный переход/leash); §6.7 параллельные угрозы (оба слота, урон, макс. 2, переход отложен любым слотом, leash чистит оба, неуязвимость фона); §6.8 aim-трекинг с локом (слежение/лок/поимка/валидация aimTrackLockMs); §6.9 explicit followUp.next A→B→C; Q9 detonation/tickDamage LOS, open-line and opt-out regressions |
| `ai.test.ts` | 17 | scoring: range-бэнд, far/close бонусы, adds-штраф, анти-спам/повтор/новизна/кд; choosePattern (детерминизм, лучший, fallback при всех кд); rememberCast; candidatesForPhase; buildAiSituation; интеграция: реакция на дистанцию, не-стакинг аддов, детерминизм последовательности; evaluateIntents; интенты/профили; цепочки (план/условия/TTL/sawFrozen/decision-scoped); rememberCast (флаги/счётчики/вооружение); followUp.next consumption/fresh TTL; pull-feasibility |
| `dodge.test.ts` | 8 | dodge direction, invulnerability, cooldown and perfect-dodge state |
| `perception.test.ts` | 6 | shared sightings and LOS-aware perception |
| `procedural-animation.test.ts` | 4 | presentation-only procedural view poses |
| `q5-q8.test.ts` | 13 | Q5 lava arena, Q6 spikes/temp walls/knockback, Q7 modifiers, Q8 stagger/perfect dodge, navigation and hook coverage |
| `q3.test.ts` | 9 | Q3 composite validation/normalization, danger union, safe intersection, single-hit detonation, view zones, lane_ring content, Perfect Dodge and safeSpawn |
| `field.test.ts` | 57 | вся полевая логика: валидация дефов; дремлющий босс/триггер; подсказки только в телеграф; leash-сброс; стены/дверь; chill→5 стаков→frozen; burn DoT; авто-атака (досягаемость/кд/мёртвая зона); босса нельзя бить спящим; геометрия всех форм; aim-повороты; покрытие enrage; execution в nova; полный лут-луп «спавн safe → выжил → победа»; фаза_2 на 50% (как в тесте) через отложенный переход; victory/death; ViewState-полнота/детерминизм; slam-танец (3 волны, красный/зелёный меняются); порядок волн; view: след+наливка; валидация стадий; cross «+»/«X»; crossfire чередование; геометрия битов; валидация cross/bar; спин: zoneRotationAt, спин-бар (стоит на зарядке, бьёт по живой ротации), персистентный тик, view-ротация; safeSpawn (рядом с игроком, внутри enrage∩радиуса, детерминизм); выживание в spawned safe; персистентный урон только внутри; случайный порядок паттернов без немедленного повтора; phase gating (p1 aimed+AoE, p2 +спины, p3 +enrage и ускорение); random active в [min,max]; неуязвимость кастера + повторное открытие окна; очистка неуязвимости при leash/окончании; конвейер саммонов (события+материализация); миньон (ходит, бьёт, убиваем, умирает с хозяином); хазард (арм, пульсы, истечение); деплой (пульс статуса, истечение); хук паттерна (спавн на телеграфе, leash чистит аддов, HUD «adds N»); валидация summon; **хук: тянет и стопит на stopDistance; колонна блокирует (LoS), открытое место — нет; уворот не ловится, ИИ не повторяет хук на кд; успешный хук планирует cleave (chain), промах — нет; ИИ: ranged-ответ на далёкого, melee вблизи (cleave на дистанции — только как chain-шаг); Q9 bolt/hook LOS opt-in)** |

| `scene.test.ts` | 12 | scene catalog validation incl. labels, area geometry, portal transition/no-bounce, zone enter/exit + snapshot, per-scene actor state, status/DoT zones, safe-vs-danger, auto-attack, determinism, playground framing/view retention, legacy boss portal/HP transfer/arm/telegraph/leash |
| `chunks.test.ts` | 3 | grid coordinates/bounds/neighbourhood, load/unload transitions and chunk snapshot isolation, suspended actor HP across reload |
| `persistence.test.ts` | 4 | JSON round-trip of active/inactive scenes and suspended actors, mid-fight legacy boss state + deterministic continuation, unknown-scene validation |
| `skeleton-content.test.ts` | 3 | serializable skeleton/assembly content registration and validation |
| `skeleton.test.ts` | 7 | skeleton joints/sockets, validation and static pose resolution |

### 10.2 Браузерный smoke — `tests/browser/smoke.mjs` (Playwright, новая multi-scene карта)
Поднимает `scripts/serve.mjs` с `PORT=4179`, headless Chromium, viewport 420×860, `hasTouch`,
`isMobile`. Проверяет boot без ошибок, новый HUD `POLYDUNGEON`/`Hub`, canvas и touch hint;
debug teleport в training + применение chill; реальный hub portal → training; pause останавливает
`timeMs`; safe core suppresses trial damage, danger hurts outside; 5× chilled → frozen;
far-corner screenshot keeps the blue player visible. Реальный центральный hub portal открывает
`boss`: проверяются legacy HUD/labels, dormant boss, arm в court, telegraph AI и return portal.
Также проверяются HUD chunk count и реальный localStorage save → restart → load с сохранением
сцены и suspended actor HP. Итого **27 проверок**. Debug buttons use `pointerdown` for open/close
and `.click()` for menu actions.
Вызов: `npm run test:browser` (требуется Playwright Chromium).

### 10.3 Пробные скрипты (`.scratch/`)
`arena_ai.mjs`, `arena_cross.mjs`, `cross.mjs`, `corner.mjs`, `far.mjs`, `hook_view.mjs`,
`cullprobe.mjs` и др. — Playwright-пробы поведения и визуальные пруфы (PNG: `arena_big.png`,
`c_plus.png`, `c_ex.png`, `d_w1..w3.png`, `drag_mid/end.png`, `hook_telegraph.png`,
`final_hook_pull.png`, `minions_big.png`, `f_enrage.png`, `corner.png`, `far.png`).
Для новой карты доступ к сессии — `window.__pd.session`, explicit scene change —
`window.__pd.goToScene(id)`, текущий view — `window.__pd.getView()`, JSON save/load —
`window.__pd.save()` / `window.__pd.load()`. Legacy field probes
используют `window.__pd.field` только при отдельном запуске старой модели; не пинните
`ctl.current` напрямую, меняйте HP через combat pipeline.

---

## 11. Реализованные требования и неиспользуемые альтернативы

1. **Зоны атаки «наливаются» по мере каста** (MMO-стиль): с первого кадра виден полный контур;
   заливка растёт к моменту детонации. Не только контур.
2. **Slam**: одновременно КРАСНАЯ (опасная) и ЗЕЛЁНАЯ (безопасная) зоны вокруг босса, цвета
   меняются между волнами (близко → средне → далеко). **Отвергнуто**: 3 нарастающих концентрических
   красных круга.
3. **Спин-зоны** — персистентные уронящие зоны: заряжаются (стоят), затем вращаются и бьют, пока
   стоишь внутри. **Отвергнуто**: спин как детонационный удар.
4. **Спины**: вращение медленнее, длительность дольше, длительность активного окна — случайная
   вокруг медианы (`randomActiveMs`).
5. **Фазы**: p1 — aimed-касты + AoE; p2 — + спины (и призывы); p3 — энрейдж + ускорение
   (`recoveryScale`). Отвергнут фиксированный round-robin (заменён ИИ).
6. **Enrage-каст**: кастер НЕУЯЗВИМ, пока кастует (телеграф+актив; punish-окно не тронуто);
   безопасная зона — случайная, рядом с игроком, внутри (enrage-радиус ∩ радиус вокруг игрока).
7. **Существующие паттерны сохранять** — они нравятся; только добавлять/настраивать.
8. **Cross (+/X)** — переиспользуемая форма для элитных мобов: паттерны = данные, не привязаны
   к боссу (тот же контроллер, профиль `basic`).
9. **Акценты/визуал вращающихся зон** и отмена fire/cold — отложены.
10. **Атака автоматическая, кнопки атаки нет**; тач-стик + единственная активная кнопка
    DODGE внизу справа; «ничего не исчезает»; дебаг-меню функционально.
11. Неактивные предложения — только как `INACTIVE_PROPOSAL` в конфиге.
12. Q5–Q7 и perfect dodge по Q8 реализованы; Q9 реализован в opt-in объёме для boss damage.
    Общий ability runtime уже есть; конкретные «ситуативные» эффекты (gravity/walls/blink и т.п.,
    раздел 13) и stagger по Q8 ещё не реализованы. Актуальный статус очереди — в разделе 13.
13. AI: одна архитектура скоринга с двумя профилями — `basic` (обычные враги: вес,
    дистанция, анти-спам) и `full` (боссы/элита: интенты и цепочки решений).
14. Хук: притягивание игрока к боссу (`pull`) с проверкой линии видимости
    (`segmentBlocked`) — препятствия блокируют захват и ordinary damage `hook_hit`;
    `bolt_hit` использует тот же opt-in LOS contract для boss detonation.
15. Chunk loading/unloading и полная JSON-персистентность сессии реализованы; boss arena
    остаётся одним persistent chunk, а regular scenes загружаются вокруг игрока.

---

## 12. История багфиксов и грабли (что уже ломалось и как чинили)

- **400→1600 hp босса.** При 400 hp бой длился ~5.3 с и заканчивался до фазы 2, поэтому
  паттерны с призывами не воспроизводились; 1600 hp даёт ~26 с боя. В `field.test.ts`
  hp-литералы привязаны к `s.boss.maxHp`; при изменении maxHp литералы.
- **Колонны и LoS.** В `applyBeatPull` и в AI (`buildAiSituation`, `scorePattern`) используется
  `segmentBlocked(world.obstacles, origin, target, 0)`; с Q9 тот же контракт проверяется в
  `detonate`/`tickDamage` для abilities с `requireLineOfSight:true` (`bolt_hit`, `hook_hit`).
  Колонны `pillar_n/pillar_s` (x 26.4..28.8, y ±(5.8..8.2)). Тестовая «скрытая» позиция за
  колонной: `{x: c.x − 9.6, y: c.y − 11.2}` (луч босс→игрок проходит через колонну, ловли нет).
- **Цепочки и «медленные» условия.** Decision-scoped планы (без `ttlMs`) + сброс `frozenSinceLastCast`
  на каждом касте = медленные условия (тотем копит фриз) никогда не успевали. Решение: `ttlMs` +
  план-локальный `sawFrozen` (`samplePlanFrozen` каждый тик) + НЕ сбрасывать план при обычных
  кастах (снимается только при потреблении viaChain). Не возвращаться к поиску followUp по
  `lastPatternId`.
- **`choosePattern` при 1 кандидате** возвращает ранний результат без цепочек/интентов — учитывать
  в тестах (напр., тест «far/close» использует два паттерна с одинаковым id 'x').
- **ai.test и сужение типов**: после `assert.equal(mem.pendingFollowUp, null)` TS сужает до `never`;
  для инспекции после ассертов — каст `(mem as AiMemory)`.
- **`forceNextPattern`** потребляется на СЛЕДУЮЩЕМ пике; если ИИ сам выбрал тот же паттерн —
  это не баг, а no-op.
- **`ctl.current` не пиннить** в пробах — использовать `dropToPhase`-подобную потерю hp или
  отложенное damage-событие.
- **Не добавлять постоянных актёров в fieldView** — `field.test.ts` ждёт
  `v.actors.length === FIELD_DUMMY_POSITIONS.length + 2` (когда саммонов нет).
- **Smoke: первый cue** может быть «PUNISH WINDOW — attack!» — поллер обязан его пропускать;
  допустимые phase_1 касты включают HOOK.
- `hp.literals` и `field.test.ts` — все `maxHp`-базы.
- `chill` имеет `stunAtStacks: 5` без `maxStacks`; заморозка за одно окно тотема не гарантирована;
  nova-цепочка намеренно редкая (~1 на 2–3 минуты в мили).
- `node --import tsx --test tests/unit/ai.test.ts` однажды завис >240 с — оборачивать в `timeout`
  и повторять; `tsx -e` inline-TS не работает — только файлы `/tmp/*.mjs`.

---

## 13. Очередь идей (актуальный статус)

Multi-scene scenes/portals реализованы отдельно (см. «Active multi-scene map»). Полные тексты —
в `PolyDungeon_PLAN.md`, раздел «Очередь идей боёв».

- **Реализовано:** Q3 (composite `dangerAreas`, intersection-safe mode, `lane_ring` content),
  Q5 (phase-3 lava ring и leash reset), Q6 (charge spikes, temporary walls и knockback),
  Q7 (arena modifier catalog, elemental surge, slippery floor и echo), perfect dodge по Q8,
  cursed/blessed (10 с, refresh-only, faction-checked explicit events), отдельный manual test range,
  и Q10 elite arena на том же controller/pattern catalog без boss phases. Elite stats являются
  provisional content, не finished balance.
- **Частично / с явным объёмом:** stagger по Q8 отложен; Q9 реализован как opt-in LOS для ordinary
  boss damage (`detonate` и `tickDamage`, `bolt_hit`/`hook_hit`), а не как универсальный LOS для
  execution или всех damage sources.
- **Deep AI core — отдельный будущий milestone:** открытое многократное тактическое планирование,
  групповая координация и адаптивное поведение ещё НЕ реализованы. **Bounded AI v2 increment
  уже реализован:** явные многошаговые цепочки через optional `followUp.next`; следующий шаг
  армируется только после consumption текущего `viaChain`-шага. Это не group coordination/adaptive
  behavior и не big-bang Deep AI core. Текущий AI v2 (`AiSituation`/`AiMemory`, профили
  `basic`/`full`, скоринг и `followUp`) остаётся фундаментом для последовательных апгрейдов;
  Q10 и последующие контентные milestones могут служить интеграционными проверками этих апгрейдов.
  Recursive `followUp.next` подключен к field content и debug `warden`: `hook → cleave → quake`
  проверен в live scene integration. Basic AI также жив в debug-only manual content; ordinary
  map placements по-прежнему пусты.
  **Combat initiative/turn order for every creature remains an explicit future deep-AI requirement;
  pattern `weight` values and target-facing are not substitutes.**
- **Не реализовано:** кровотечение из Q4, Q11 rogue-награда после боя, skeleton AI models,
  Deep AI, group coordination и adaptive AI. Cursed/blessed из Q4 реализованы.
- **Актуальный порядок работ:** Q10 (этот increment) → core ability system → ability
  variations/combinations → balance and abuse/problem checks → только затем reconsider Q11
  boss-fight rewards. Q8 stagger остаётся отдельной отложенной задачей.

**Ситуативные способности, которые ещё не реализованы как generic abilities:** конус-толчок/knockback;
гравитационная воронка; блинк/обмен позициями; зеркальный двойник; замедление времени;
сайленс/блок хила; отражение снарядов; кража баффов; якорные цепи (рут); ветряной коридор.
Charge spikes/temp walls и phase-3 lava уже существуют как конкретный boss content, а не как
общий ability runtime.

---

## 14. Порядок сборки проекта с нуля (критерии приёмки)

Порядок сборки компонентов (соответствует шагам 1–8):

1. **Каркас**: `package.json` (скрипты §1), `tsconfig.json` (strict, NodeNext, noEmit,
   include engine/game/tests, lib ES2022+DOM, types node), установить deps.
2. **core: types/math/rng/schema/registry/config/events/results** → тесты `core-foundation`.
3. **definitions.ts** (все интерфейсы + валидаторы + DefinitionSet + validateReferences) → тесты
   `definitions`.
4. **combat-contracts + combat.ts + status.ts** (preview/apply, execute-контекст, статусы, freeze,
   DoT) → тесты `combat`, `status`. Инвариант: preview не мутирует.
5. **sim: actor/world/input/collision/simulation** (fixed step, resolveMove, serialize) → тесты
   `simulation`. Убедиться: побайтная воспроизводимость и pause/advance.
6. **boss.ts**: state machine битов, геометрия зон, aim, safeSpawn, tickBoss, detonate/tickDamage,
   фазы, неуязвимость → тесты `boss`.
7. **summons.ts** (спавн через события, тик миньонов/хазардов/деплоев, clear) и
   **pulls.ts** (applyPull/tickPulls) + `segmentBlocked` в collision.
8. **ai.ts** (память, ситуация, интенты, скоринг, цепочки, профили) → тесты `ai`.
9. **content/field.ts** (все числа §7) + **game/field.ts** (сессия, stepField, авто-атака, триггер)
   → тесты `field` (57).
10. **view-state + field-view** (маппинг зон/HUD/msg/тетеринг).
11. **adapters** (клавиатура/тач), **debug-menu**, **renderer2d** (проще), **renderer3d** (three),
    **main.ts**, **index.html**.
12. **scripts** (build-single/serve), сборка, копии релиза; **smoke.mjs** — зелёный.
13. Прогнать `npm run typecheck`, `npm test` (363), `npm run build`, `npm run test:browser` (все проверки).
14. **Активная multi-scene карта:** `content/scenes.ts` → `world.ts` → `world-view.ts` → `main.ts`;
    проверить порталы, сохранение состояния сцен, status/DoT, safe/damage, авто-атаку и boss delegate.

Критерии готовности активной карты: typecheck чисто; 363/363 unit tests; все browser smoke
проверки; hub имеет пять видимых порталов; переход не вызывает instant-bounce; состояние
актёров локации сохраняется; chill/burn и safe/damage работают через combat pipeline; обычные
AI-test enemy создаются debug-кнопками в manual range, а авто-атака использует их как targets; старая
босс-арена открывается отдельным порталом и сохраняет phases/summons/telegraphs/leash; Q10 elite
arena открывается отдельным порталом и сохраняет phase-less controller/patterns без boss
transitions; labels видимы в обоих renderers; chunk loading/unloading и JSON save/load
восстанавливают все сцены, suspended-актёров и scene-owned AI controllers. Inactive status/DoT
lifecycle follows the shared clock. Legacy field/boss критерии выше остаются регрессионной
спецификацией старой модели.

---

## 15. Связанные документы

- `PolyDungeon_PLAN.md` — история шагов 1–8 с замерами, очередь идей Q1–Q11.
- `uploads/PolyDungeon_REWRITE_BRIEF.md` — архитектурные требования и оси боя.
- `tests/unit/*.test.ts` — исполняемая спецификация поведения (289 теста).
