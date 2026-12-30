# PolyDungeon

Браузерная экшн-игра: чистое детерминированное ядро на TypeScript (без DOM) + data-driven
контент + 3D-рендер на three.js (кубы-плейсхолдеры, Canvas2D-фолбэк).

Что уже есть: одно большое тестовое поле (100×100), двор босса с триггером входа/leash-сброса,
15 паттернов атак с MMO-телеграфами (slam-«танец», cone/line/ring/aabb, cross «+»/«X»,
вращающиеся зоны, призывы миньонов/хазардов/тотемов, enrage-нова с исполнением), фазы по HP (60% / 30%) с 1.2-секундным окном смены фазы (неуязвимость и сброс
статусов/AI-цепочки босса), параллельная фоновая угроза рядом с основным кастом (максимум 2), AI-движок решений (интенты + цепочки hook→cleave, totem→nova), хук с проверкой
линии видимости, общее восприятие и flow field для массовой AI-толпы (один инкрементный расчёт пути на всех врагов; знание о игроке расшаривается между AI), charge с подготовкой коридора (шипы-ловушки и временные стены-воронки перед рывком), уменьшающаяся арена в фазе 3 (кольцо лавы жжёт внешний пол), случайный модификатор боя (стихийный всплеск / скользкий пол / эхо-касты), perfect dodge с баффом «adrenaline» (stagger босса отложен до движка способностей). Управление: клавиатура + тач-стик, **атака автоматическая**.

## Управление

| Действие | Клавиатура | Тач |
|---|---|---|
| Движение | WASD / стрелки | стик (левая часть экрана) |
| Атака | автоматически по ближайшей цели | автоматически |
| Рестарт | `R` (или тап по оверлею после смерти/победы) | тап по оверлею |
| Пауза | `P` | — |
| Debug-меню (телепорты, пауза, скорость 1–8×, тестовые статусы) | `` ` `` или `F3` | кнопка ⚙ DEBUG |

## Требования

- Node.js 20+ и npm.

## Команды

```bash
npm ci                # установка зависимостей строго по package-lock.json
npm run build         # esbuild-бандл + инлайн в один файл → release/polydungeon.html
npm run serve         # локальный сервер: http://localhost:4173 (отдаёт release/polydungeon.html)
npm test              # 205 юнит-тестов (node --test + tsx, без браузера)
npm run typecheck     # tsc --noEmit (strict, NodeNext)
npm run test:browser  # Playwright smoke (нужен: npx playwright install chromium)
```

`npm run build` = `build:bundle` (esbuild → `game/bundle.js`) + `scripts/build-single.mjs`
(инлайн бандла в `game/index.html` → **`release/polydungeon.html`**). Игра упакована целиком
(three.js внутри, внешних ассетов нет) — этот один HTML можно открыть или залить куда угодно.

## Структура проекта

```
engine/
  core/          чистое ядро (без DOM): типы, математика, RNG (mulberry32), реестры,
                 определения + валидация, combat-события/результаты, боевой пайплайн
                 preview→apply, статусы
  sim/           живое состояние: actor, world (сериализация), input, collision (+LoS),
                 pulls (хук-тяга), fixed-step simulation, boss (state machine атак),
                 ai (движок решений: интенты/скоринг/цепочки/профили), summons
  adapters/      DOM-адаптеры ввода: клавиатура, тач-стик
game/
  content/       ВСЯ контентная дата: поле, зоны, босс, 15 паттернов, статусы, абилки
  field.ts       сессия поля (без DOM): авто-атака, триггер арены, шаг симуляции
  field-view.ts  ViewState для рендера: зоны/акторы/HUD (рендеры не знают про геймплей)
  render/        renderer3d.ts (three.js, InstancedMesh) + renderer2d.ts (Canvas2D фолбэк)
  main.ts        точка входа: rAF-цикл, ввод, HUD, debug-меню, window.__pd
  index.html     каркас страницы
scripts/         build-single.mjs (инлайн в один HTML), serve.mjs (статика :4173)
tests/
  unit/          10 файлов, 205 тестов (ядро, бой, статусы, симуляция, босс, AI, поле)
  browser/       smoke.mjs — Playwright-проверка собранной игры
docs (в корне):  PolyDungeon_ENGINE_HANDOFF.md — тех. спецификация движка и логики;
                 PolyDungeon_PLAN.md — история шагов и очередь идей;
                 uploads/PolyDungeon_REWRITE_BRIEF.md — исходный бриф
```

Архитектурные инварианты: весь бой идёт через один путь `CombatEvent → preview (чисто) →
apply`; симуляция детерминирована сидом (`world.rng`); рендеры видят только `ViewState`;
контент — данные, не код.

## Деплой на GitHub Pages (автоматически)

В репозитории лежит workflow **`.github/workflows/deploy.yml`**: при пуше в `main`
(или ручном запуске) он выполняет `npm ci` → `npm run typecheck` → `npm test` →
`npm run build`, копирует `release/polydungeon.html` как `index.html` и публикует его
через официальные `actions/configure-pages`, `actions/upload-pages-artifact` и
`actions/deploy-pages`. Внешних ассетов у игры нет — сайт состоит из одного `index.html`.

Включение (один раз, в настройках репозитория):

1. Запушьте проект в репозиторий GitHub, ветка по умолчанию — **`main`**.
2. Откройте **Settings → Pages**.
3. В блоке **Build and deployment → Source** выберите **GitHub Actions**.
4. Сделайте пуш в `main` (или запустите workflow вручную: вкладка **Actions →
   Deploy to GitHub Pages → Run workflow**).
5. Через 1–2 минуты игра будет доступна по адресу
   `https://<ваш-username>.github.io/<имя-репозитория>/`.

Сборка в репозиторий не коммитится: `node_modules/`, `game/bundle.js(.map)`, `release/`,
`dist/` и т.п. перечислены в `.gitignore` — артефакты создаются в CI.

## Лицензия

Код проекта — ваш. В бандл входит [three.js](https://threejs.org/) (MIT, © Three.js Authors) —
лицензия сохранена в собранном HTML.
