/**
 * Deploy dry run: builds exactly as the Pages workflow does (base /maji-pay/), serves dist under that sub-path with a
 * plain static server, and checks that the page, every script, style and worker file it names, the manifest, the
 * icons and 404.html all answer 200 from there. Run: `npm run dry-run`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const BASE = '/maji-pay/';
execFileSync('npx', ['vite', 'build', '--outDir', 'dist-pages'], {
  env: { ...process.env, BASE_PATH: BASE },
  stdio: 'ignore',
});
const types: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain',
};
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (!url.pathname.startsWith(BASE)) {
    res.writeHead(404).end();
    return;
  }
  const rel = normalize(url.pathname.slice(BASE.length) || 'index.html');
  try {
    const body = readFileSync(join('dist-pages', rel.endsWith('/') ? `${rel}index.html` : rel));
    res.writeHead(200, { 'content-type': types[extname(rel)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise<void>((r) => server.listen(4818, '127.0.0.1', r));
const get = (p: string) => fetch(`http://127.0.0.1:4818${BASE}${p}`).then((r) => r.status);
let failed = 0;
const must = async (p: string) => {
  const s = await get(p);
  if (s !== 200) {
    failed++;
    console.log(`${s} ${p}`);
  }
};
const html = readFileSync('dist-pages/index.html', 'utf8');
const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
  .map((m) => m[1] as string)
  .filter((h) => h.startsWith(BASE));
for (const r of refs) if (!r.startsWith(BASE)) failed++;
for (const r of refs) await must(r.slice(BASE.length));
for (const p of [
  '',
  'sw.js',
  'manifest.webmanifest',
  'favicon.svg',
  'robots.txt',
  '404.html',
  'icons/icon-192.png',
  'icons/icon-512.png',
])
  await must(p);
const sw = readFileSync('dist-pages/sw.js', 'utf8');
const files = JSON.parse(/const FILES = (\[.*?\]);/.exec(sw)?.[1] ?? '[]') as string[];
for (const f of files) await must(f === './' ? '' : f);
console.log(
  `dry run: ${refs.length} referenced files, ${files.length} cached files, ${failed} failed; every reference starts with ${BASE}`,
);
server.close();
if (failed) process.exit(1);
