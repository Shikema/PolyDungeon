# PolyDungeon

Браузерная экшн-игра: TypeScript-ядро без DOM, контент задан данными и 3D-рендер на three.js (с Canvas2D-фолбэком).

**[Играть в PolyDungeon](https://shikema.github.io/PolyDungeon/)**

Hub с тремя порталами: тренировочная локация, crossfire-испытание и восстановленная старая босс-арена. На карте есть визуальные подписи локаций и порталов. Управление с клавиатуры и сенсорного экрана.

## Управление

| Действие | Клавиатура | Тач |
|---|---|---|
| Движение | WASD / стрелки | стик |
| Атака | автоматически | автоматически |
| Пауза | `P` | — |
| Рестарт | `R` | тап по оверлею |
| Debug-меню | `F3` или `` ` `` | ⚙ DEBUG |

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
- `game/` — контент, рендер и главный модуль.
- `scripts/` — сборка и локальный сервер.
- `tests/` — тесты.

Документация: [техническая спецификация](PolyDungeon_ENGINE_HANDOFF.md), [план](PolyDungeon_PLAN.md), [исходный бриф](uploads/PolyDungeon_REWRITE_BRIEF.md).

## Деплой

При пуше в `main` GitHub Actions собирает игру и публикует её в GitHub Pages.

## Лицензия

[MIT](LICENSE). В сборку входит three.js (MIT).
