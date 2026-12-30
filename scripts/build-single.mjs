// scripts/build-single.mjs — inlines bundle.js into a single self-contained HTML.
// Uses a function replacement so `$` sequences in the minified JS are never treated
// as String.replace patterns (that bug inserted HTML fragments into the script).
// Creates the output directory: `release/` is gitignored, so it does not exist
// on a fresh clone / CI runner until this script (or `npm run build`) makes it.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
const OUT = 'release/polydungeon.html';
const html = readFileSync('game/index.html', 'utf8');
const js = readFileSync('game/bundle.js', 'utf8').replace(/<\/script>/gi, '<\\/script>');
const marker = '<script src="./bundle.js"></script>';
if (!html.includes(marker)) throw new Error('build-single: script marker not found in game/index.html');
const out = html.replace(marker, () => `<script>\n${js}\n</script>`);
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, out);
console.log(`${OUT} (${(out.length / 1024).toFixed(0)} KB)`);
