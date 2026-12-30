# PolyDungeon

Браузерная экшн-игра: TypeScript-ядро без DOM, контент задан данными и 3D-рендер на three.js (с Canvas2D-фолбэком).

**[Играть в PolyDungeon](https://shikema.github.io/PolyDungeon/)**

Hub с тремя порталами: тренировочная локация, crossfire-испытание и восстановленная старая босс-арена. На карте есть визуальные подписи локаций и порталов. Управление с клавиатуры и сенсорного экрана.

Сцены загружаются по чанкам вокруг игрока: загруженные актёры симулируются и рендерятся, выгруженные сохраняют своё состояние и возвращаются при подходе. HUD показывает число загруженных чанков. В debug-меню доступны **Save session / Load session**: снимок сохраняется в `localStorage` и включает все сцены, выгруженных актёров, таймеры зон, RNG и состояние legacy-босса.

## Управление

| Действие | Клавиатура | Тач |
|---|---|---|
| Движение | WASD / стрелки | стик |
| Dodge | `Space` | кнопка DODGE внизу справа |
| Атака | автоматически | автоматически |
| Пауза | `P` | — |
| Рестарт | `R` | тап по оверлею |
| Debug-меню / сохранение | `F3` или `` ` `` → Save / Load | ⚙ DEBUG → Save / Load |

`dodge` — единственная активная геймплейная кнопка. Направление берётся из текущего
ввода движения, а не из `facing` героя. Обычный dodge даёт invulnerability на 0.2 с;
perfect dodge (выход из danger zone в окне 150 мс до детонации) дополнительно даёт
speed boost `adrenaline`. Cooldown — 2000 мс. Атака и остальные способности остаются
автоматическими/пассивными; других активных ability-кнопок нет.

## Локальный запуск

Нужны Node.js 20+ и npm.

```bash
npm ci
npm run build
npm run serve
```

Откройте `http://localhost:4173`. Файл `release/polydungeon.html` автономный и не требует внешних ассетов.

## Проверки

```bash
npm run typecheck
npm test
npm run test:browser  # требуется Playwright Chromium
```

## Структура

- `engine/` — ядро и симуляция.
- `game/` — контент, рендер, chunk lifecycle (`world.ts`) и JSON-снимки сессии (`persistence.ts`).
- `scripts/` — сборка и локальный сервер.
- `tests/` — тесты.

Документация: [техническая спецификация](PolyDungeon_ENGINE_HANDOFF.md), [план](PolyDungeon_PLAN.md), [исходный бриф](uploads/PolyDungeon_REWRITE_BRIEF.md).

## Деплой

При пуше в `main` GitHub Actions собирает игру и публикует её в GitHub Pages.

## Лицензия

[MIT](LICENSE). В сборку входит three.js (MIT).
