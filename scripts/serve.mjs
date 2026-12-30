// scripts/serve.mjs — tiny static server for local preview (no deps).
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
const root = process.cwd();
const port = Number(process.env.PORT || 4173);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.map': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  const path = join(root, url === '/' ? 'release/polydungeon.html' : url);
  if (!existsSync(path)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' });
  res.end(readFileSync(path));
}).listen(port, '0.0.0.0', () => console.log(`serving http://0.0.0.0:${port}/`));
