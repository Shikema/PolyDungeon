> **Исторический чек-лист.** Актуальный статус и приоритеты ведутся в [`PolyDungeon_STATUS.md`](PolyDungeon_STATUS.md); ручную acceptance-проверку смотри в его разделе 7.

# Manual test range — чек-лист в игре

Дата: 2026-12-30

## Как открыть

1. В Hub иди в нижний portal **Manual test range** или открой debug (`F3` / `` ` ``) и нажmi **Hub manual portal**.
2. Для детерминированных проверок включи **Pause / resume**. Debug teleports и статусные кнопки все равно применяются мгновенно.
3. Автоматические browser smoke проверки уже проходят; этот список нужен для ручной проверки в живой игре, а не вместо unit/browser тестов.

## Debug menu and HUD

- Debug категории collapsible: **Map**, **Save / load**, **Simulation**, **Boss AI**, **Teleport (player)**, **Test actions**, **Debug summons**. На телефоне технические rows `Chunks`, `Zone`, `Dummies alive` и `Enemies` скрыты; их можно посмотреть в debug readout.
- **Simulation** содержит `Speed 0.25×` и `Speed 0.5×` для настоящего slow motion, а также `1×`, `2×`, `4×`, `8×` и **Pause / resume**.
- **Boss AI / pattern controls** доступны в boss/elite arena и после debug-summoning AI actor в manual range: actor/profile, текущая фаза, eligible patterns, **Force next main**, **Force next background** и **Clear forced patterns**. Кнопки используют существующие debug hooks controller и не меняют AI правила или content allow-list.
- **Test actions** дополнены **Damage enemy 25**, **Damage enemy pure 25** и **Clear player statuses**. Урон проходит через combat pipeline; очистка использует explicit `statusRemoveEvent` для активных статусов.
- HP в HUD и nameplates текстовое `current / max`; графических HP bars больше нет. Строка `AI` в boss scene показывает текущий pattern и stage.
- Правило для дальнейшей разработки: важная новая механика должна получить debug-кнопку в соответствующей категории и вызывать существующий gameplay/engine API, а не дублировать её логику.

## Manual range: polygons and entities

| Area | What to check |
|---|---|
| **Chill · stacks freeze at 5** | `chilled` применяется через explicit `statusApply`; на 5 стаках появляется `frozen`. |
| **Burn · damage over time** | `burning` наносит периодический magical урон и удаляет opposing statuses по существующим правилам. |
| **Damage polygon / Safe core** | Вне safe core красная зона наносит physical урон; внутри safe core тот же damage zone подавляется. |
| **Cover** | Два существующих obstacle прямоугольника проверяются движением и там, где ability уже использует LoS. |
| **Debug AI roster** | Manual range starts with no ordinary enemy placements. Debug buttons summon Dummy, legacy dummy, Sentinel, Biped, Quadruped, Flyer and Crawler; each receives a live basic pattern controller in addition to simple pursuit. |
| **Boss entity** | `warden` is summonable through the debug roster and receives a full pattern controller. Its current-phase pool includes the authored recursive `hook → cleave → quake` plan; boss/elite arenas retain their separate phase and leash rules. |
| **Debug summon pad** | Кнопки призывают существующие definitions рядом с игроком и регистрируют их в targets/HUD. |

Debug summon buttons: **Summon Dummy, Legacy dummy, Sentinel, Biped, Quadruped, Flyer, Crawler, Boss entity, Adjutant, Acid pool, Frost totem, Spike trap, Lava pool**.

For the recursive-chain check, summon **Boss entity**, place the player roughly eight units away with clear line of sight, and use **Force next main → hook**. After a successful pull and the `cleave` follow-up, apply **Frozen** during that cleave window; the full controller should then start `quake` as the next chain step. The automated live-scene regression performs this sequence through the same simulation APIs.

- **Adjutant** — существующий minion: movement/melee через `tickSummons`.
- **Acid pool**, **Spike trap**, **Lava pool** — существующие hazards с их existing pulse/arm/knockback behavior.
- **Frost totem** — существующий deployable, применяющий `chilled`.
- Boss entity button создаёт debug actor с full pattern AI, а не статическую placement. Для проверки boss phases, arena modifiers и leash используй Boss arena.

## Cursed / blessed manual checks

Оба статуса длятся **10 секунд**. Повторное применение только обновляет duration; stacks остаются `1`.

| Debug button | Source → target | Ожидаемый результат |
|---|---|---|
| **Apply cursed to target** | player → opposing enemy | Enemy outgoing physical damage ×0.8; incoming damage ×1.3. |
| **Apply blessed to self** | player → own faction | Player outgoing damage ×1.2; incoming damage ×0.8. |
| **Enemy curses player** | living enemy → player | Player outgoing damage ×0.8; incoming damage ×1.3. |
| **Damage self pure 25** | debug → player | Ровно 25 HP даже при активных cursed/blessed; pure remains exempt. |

For a simple ordinary 10-damage check (unit tests use the same pipeline):

- cursed target: `10 × 1.3 = 13` incoming;
- cursed source: `10 × 0.8 = 8` outgoing;
- blessed source: `10 × 1.2 = 12` outgoing;
- blessed target: `10 × 0.8 = 8` incoming;
- with both cursed source and target: `10 × 0.8 × 1.3 = 10.4` for ordinary damage, but pure damage remains `10`.

Invalid faction events are rejected by the engine: cursed cannot target the source's own team, blessed cannot target the opposing team, and cursed/blessed cannot use a missing/debug pseudo-source. Other explicit statuses retain their existing zone/debug behavior.

## Boss-only mechanics: use the real boss arena

The manual range does not fake these mechanics with static polygons. They already have live instances in the **Boss arena** test polygon:

- boss controller, deterministic pattern selection, phases and phase transitions;
- telegraphs, danger/safe shapes, execution and recovery windows;
- hook/pull, temporary walls, summons and phase-3 lava;
- perfect dodge / `adrenaline`, dodge invulnerability and leash/reset;
- arena modifiers and optional echo/parallel threats.

Use **Boss court** debug teleport for these checks. The manual range's debug `warden` has a live full-pattern controller for ordinary scene AI testing, but it does not replace the boss arena's phase transitions, arena modifiers or leash rules.

## Persistence and regression

- Summon an adjutant or basic-AI enemy, apply a status, save, restart and load: the manual scene, summoned target, summon registry, status and scene-owned AI controller should survive, including a chunk-suspended actor.
- While another scene is active, status durations and due DoT ticks age on the shared session clock; movement and AI casting stay paused. Check both live and chunk-suspended actors on return.
- Load an old version-1 save made before the manual scene existed: it should load with a fresh empty manual scene; unknown scene IDs must still be rejected.
- Check that training, trial and the legacy boss arena still work after adding the fifth scene.

## Automated evidence

- Unit: **363/363**, including live basic/full AI, recursive chain and inactive status/DoT coverage.
- Browser: all real DOM/button checks passed, including manual portal, debug-only summon, cursed/blessed, pure damage, slow motion, textual/mobile HUD, AI debug controls and AI-controller save/restore.
- Typecheck and production build: passed.
