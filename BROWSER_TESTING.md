# Browser smoke: установка Chromium и запуск

`npm test` (unit) не требует браузера. `npm run test:browser` использует
Playwright Chromium и настоящий canvas/WebGL/touch/localStorage.

Бrowser binary, Playwright cache и каталоги `/tmp/al2023` не находятся в Git.
Поэтому после создания новой песочницы их может не быть, даже если раньше smoke
уже проходил. Не нужно удалять или восстанавливать исходные файлы проекта.

## Если Chromium уже установлен

Проверьте обычный запуск:

```bash
npm run build
LD_LIBRARY_PATH=/tmp/al2023/lib:/tmp/pd-al2023/lib npm run test:browser
```

Если система использует другой набор библиотек, оставьте только нужные пути в
`LD_LIBRARY_PATH`.

## Если browser отсутствует

Ниже — процедура, которая была проверена в Debian 12 / Node 22 с Playwright
1.66.1. Пакет берётся из npm registry; скачивание с Playwright CDN не требуется.
Lifecycle-скрипты отключены, все артефакты остаются вне репозитория.

### 1. Скачать и распаковать npm-пакет

```bash
mkdir -p /tmp/pd-browser-install
npm pack --ignore-scripts --pack-destination /tmp/pd-browser-install \
  @sparticuz/chromium@158.0.1
tar -xzf /tmp/pd-browser-install/sparticuz-chromium-158.0.1.tgz \
  -C /tmp/pd-browser-install
npm install --prefix /tmp/pd-browser-install --ignore-scripts \
  --no-audit --no-fund modern-tar@0.8.7
```

### 2. Извлечь Chromium и системные библиотеки

```bash
node --input-type=module <<'EOF'
import Chromium, { inflate } from '/tmp/pd-browser-install/package/build/index.js';

const bin = '/tmp/pd-browser-install/package/bin';
const executable = await Chromium.executablePath(bin);
// On Debian this archive is not extracted automatically by the helper.
await inflate(`${bin}/al2023.tar.br`);
console.log(executable);
EOF

LD_LIBRARY_PATH=/tmp/al2023/lib /tmp/chromium --version
```

Ожидаемый результат: `/tmp/chromium` и версия Chromium 158.x. Helper также
извлекает fonts и SwiftShader во `/tmp`.

### 3. Подключить binary к неизменённому smoke-тесту

Для Playwright 1.66.1 создайте обе возможные paths к одному binary:

```bash
mkdir -p \
  /home/user/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64 \
  /home/user/.cache/ms-playwright/chromium-1260/chrome-linux64
ln -sf /tmp/chromium \
  /home/user/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell
ln -sf /tmp/chromium \
  /home/user/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome
```

Если версия Playwright изменилась, используйте revision из её сообщения об
отсутствующем executable вместо `1260`. Альтернатива — передавать
`executablePath: '/tmp/chromium'` непосредственно в `chromium.launch()`.

### 4. Запустить все synthetic browser checks

```bash
npm run build
LD_LIBRARY_PATH=/tmp/al2023/lib:/tmp/pd-al2023/lib npm run test:browser
```

Успешный финал: `all browser smoke checks passed`. После установки
`git status --short` должен оставаться чистым: `/tmp`, npm cache и Playwright
cache в коммит не входят.
