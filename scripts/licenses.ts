/**
 * Lists the licence of every installed package from package-lock.json and fails on any that is not permissive
 * (MIT, Apache-2.0, ISC, BSD, 0BSD, BlueOak, Python-2.0, CC0, CC-BY, Unlicense). Writes docs/measurements/LICENSES.md.
 * Run: `npm run licenses`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

interface Entry {
  dev?: boolean;
  license?: string | { type?: string };
}
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, Entry> };
const ok =
  /^(MIT|Apache-2\.0|ISC|BSD-[23]-Clause|0BSD|BlueOak-1\.0\.0|Python-2\.0|CC0-1\.0|CC-BY-4\.0|Unlicense|MIT-0)$/;
const by = new Map<string, { prod: string[]; dev: string[] }>();
const bad: string[] = [];
const exceptions: string[] = [];
/**
 * Build and test tools used unmodified and never shipped in the built site: MPL-2.0 (a file-level licence) for axe and
 * lightningcss, and the source-available FSL-1.1-Apache-2.0 (converts to Apache-2.0 after two years; its restriction is on
 * competing with the licensor's own service) for the Sentry client that Lighthouse depends on.
 */
const DEV_EXCEPTIONS = /^(axe-core|@axe-core\/playwright|lightningcss(-.*)?|sentry)$/;

for (const [path, e] of Object.entries(lock.packages)) {
  if (path === '') continue;
  const name = path.replace(/^.*node_modules\//, '');
  let license = typeof e.license === 'string' ? e.license : e.license?.type;
  if (!license && existsSync(`${path}/package.json`)) {
    const pj = JSON.parse(readFileSync(`${path}/package.json`, 'utf8')) as { license?: string };
    license = pj.license;
  }
  license ??= 'UNKNOWN';
  const parts = license.replace(/[()]/g, '').split(/\s+(?:OR|AND)\s+/);
  const good = parts.some((p) => ok.test(p));
  if (!good && e.dev && DEV_EXCEPTIONS.test(name)) exceptions.push(`${name}: ${license}`);
  else if (!good) bad.push(`${name}: ${license}`);
  const bucket = by.get(license) ?? { prod: [], dev: [] };
  (e.dev ? bucket.dev : bucket.prod).push(name);
  by.set(license, bucket);
}

const lines = [...by.entries()]
  .sort((a, b) => b[1].prod.length + b[1].dev.length - (a[1].prod.length + a[1].dev.length))
  .map(
    ([l, v]) =>
      `| ${l} | ${v.prod.length} | ${v.dev.length} | ${[...v.prod].sort().slice(0, 12).join(', ')}${v.prod.length > 12 ? ', ...' : ''} |`,
  );
const md = [
  '# Dependency licences',
  '',
  'From `package-lock.json` by `npm run licenses`. Every licence must be permissive (MIT, Apache-2.0, ISC, BSD, 0BSD, BlueOak and similar).',
  '',
  `Not permissive: **${bad.length}**${bad.length ? ' (' + bad.join('; ') + ')' : ''}`,
  '',
  '| Licence | Runtime packages | Dev-only packages | Runtime packages (first 12) |',
  '|---|---|---|---|',
  ...lines,
  '',
].join('\n');
mkdirSync('docs/measurements', { recursive: true });
writeFileSync('docs/measurements/LICENSES.md', md);
console.log(
  `${Object.keys(lock.packages).length - 1} packages, ${bad.length} not permissive, ${exceptions.length} dev-only MPL-2.0 exceptions`,
);
for (const b of bad) console.log('  ' + b);
if (bad.length) process.exit(1);
