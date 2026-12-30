# Manual test range — чек-лист в игре

Дата: 2026-12-30

## Как открыть

1. В Hub иди в нижний portal **Manual test range** или открой debug (`F3` / `` ` ``) и нажmi **Hub manual portal**.
2. Для детерминированных проверок включи **Pause / resume**. Debug teleports и статусные кнопки все равно применяются мгновенно.
3. Автоматические browser smoke проверки уже проходят; этот список нужен для ручной проверки в живой игре, а не вместо unit/browser тестов.

## Manual range: polygons and entities

| Area | What to check |
|---|---|
| **Chill · stacks freeze at 5** | `chilled` применяется через explicit `statusApply`; на 5 стаках появляется `frozen`. |
| **Burn · damage over time** | `burning` наносит периодический magical урон и удаляет opposing statuses по существующим правилам. |
| **Frozen · stun** | `frozen` останавливает движение; повторное применение не создаёт новый AI или дополнительный эффект. |
| **Damage polygon / Safe core** | Вне safe core красная зона наносит physical урон; внутри safe core тот же damage zone подавляется. |
| **Cover** | Два существующих obstacle прямоугольника проверяются движением и там, где ability уже использует LoS. |
| **Existing enemy roster** | Dummy, legacy dummy, Sentinel, Biped, Quadruped, Flyer, Crawler — все существующие обычные entity definitions placement. Автоатака использует их как targets. |
| **Boss entity** | `warden` присутствует как статичная entity для проверки placements/HUD. Это не boss AI: настоящий controller находится в Boss arena. |
| **Debug summon pad** | Кнопки призывают существующие definitions рядом с игроком и регистрируют их в targets/HUD. |

Debug summon buttons: **Summon Dummy, Legacy dummy, Sentinel, Biped, Quadruped, Flyer, Crawler, Boss entity, Adjutant, Acid pool, Frost totem, Spike trap, Lava pool**.

- **Adjutant** — существующий minion: movement/melee через `tickSummons`.
- **Acid pool**, **Spike trap**, **Lava pool** — существующие hazards с их existing pulse/arm/knockback behavior.
- **Frost totem** — существующий deployable, применяющий `chilled`.
- Boss entity button создаёт ещё одну статичную placement; для AI используй Boss arena, а не manual placement.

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

Use **Boss court** debug teleport for these checks. The manual range's static `warden` is only an entity placement.

## Persistence and regression

- Summon an adjutant, apply a status, save, restart and load: the manual scene, summoned target, summon registry and status should survive.
- Load an old version-1 save made before the manual scene existed: it should load with a fresh manual scene; unknown scene IDs must still be rejected.
- Check that training, trial and the legacy boss arena still work after adding the fifth scene.

## Automated evidence

- Unit: **302/302**.
- Browser: **35/35** real DOM/button checks, including manual portal, summon, cursed/blessed and pure damage.
- Typecheck and production build: passed.
