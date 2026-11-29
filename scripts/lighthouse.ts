/**
 * Runs Lighthouse (mobile profile, simulated Slow 4G and 4x CPU slowdown, its defaults) on the public views and
 * writes docs/measurements/LIGHTHOUSE.md. Lighthouse is fetched by `npx` at a pinned version and is not a dependency
 * of the project. Views behind a sign-in cannot be audited (a fresh browser profile per run), so the app views are
 * covered by axe, the perf script and the browser tests.
 *
 * Usage: `npm run lighthouse` (local preview) or `MAJI_URL=https://victor-wambua.github.io/maji-pay npm run lighthouse`.
 * Needs CHROME_PATH when the system has no Chrome.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { BASE, ensureServer } from './serve.ts';

/** Local and live runs write to different files, so one does not overwrite the other. */
const TAG = /127\.0\.0\.1|localhost/.test(BASE) ? 'local' : 'live';

const VERSION = '13.6.0';
const views = [
  ['Landing page', `${BASE}/`],
  ['Guided path', `${BASE}/#/guide`],
  ['Customer sign-in (loads the database engine)', `${BASE}/#/pay`],
  ['Staff sign-in (loads the database engine)', `${BASE}/#/signin?role=treasurer`],
] as const;

interface Lhr {
  categories: Record<string, { score: number | null }>;
  audits: Record<
    string,
    { id: string; score: number | null; scoreDisplayMode: string; displayValue?: string }
  >;
}

const stop = await ensureServer();
const rows: string[] = [];
const summary: Record<string, unknown>[] = [];
for (const [name, url] of views) {
  const r = spawnSync(
    'npx',
    [
      'lighthouse',
      url,
      '--output=json',
      '--output-path=stdout',
      '--quiet',
      '--only-categories=performance,accessibility,best-practices,seo',
      '--chrome-flags=--headless=new --no-sandbox',
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0) throw new Error(`lighthouse failed for ${url}: ${r.stderr.slice(0, 400)}`);
  const lhr = JSON.parse(r.stdout) as Lhr;
  const score = (k: string) => Math.round((lhr.categories[k]?.score ?? 0) * 100);
  const metric = (id: string) => lhr.audits[id]?.displayValue ?? '';
  rows.push(
    `| ${name} | ${score('performance')} | ${score('accessibility')} | ${score('best-practices')} | ${score('seo')} | ${metric('largest-contentful-paint')} | ${metric('cumulative-layout-shift')} | ${metric('total-blocking-time')} | ${metric('total-byte-weight').replace('Total size was ', '')} |`,
  );
  const below = Object.values(lhr.audits)
    .filter(
      (a) =>
        a.score !== null &&
        a.score < 0.9 &&
        !['informative', 'notApplicable', 'manual'].includes(a.scoreDisplayMode),
    )
    .map((a) => `${a.id} (${a.score})`);
  summary.push({
    name,
    url,
    performance: score('performance'),
    accessibility: score('accessibility'),
    bestPractices: score('best-practices'),
    seo: score('seo'),
    lcp: metric('largest-contentful-paint'),
    cls: metric('cumulative-layout-shift'),
    tbt: metric('total-blocking-time'),
    bytes: metric('total-byte-weight'),
    auditsBelow90: below,
  });
}
stop();
mkdirSync('docs/measurements', { recursive: true });
writeFileSync(
  `docs/measurements/lighthouse-${TAG}.json`,
  JSON.stringify({ base: BASE, lighthouse: VERSION, summary }, null, 2) + '\n',
);
const md = [
  '# Lighthouse (mobile)',
  '',
  `Run by \`npm run lighthouse\` (Lighthouse ${VERSION}) against ${BASE}. Mobile form factor, simulated throttling (Slow 4G, 4x CPU). Categories: performance, accessibility, best practices, SEO.`,
  '',
  '| View | Performance | Accessibility | Best practices | SEO | LCP | CLS | TBT | Total bytes |',
  '|---|---|---|---|---|---|---|---|---|',
  ...rows,
  '',
  ...summary
    .filter((s) => (s.auditsBelow90 as string[]).length)
    .map((s) => `- ${s.name}: audits scoring below 0.9: ${(s.auditsBelow90 as string[]).join(', ')}`),
  '',
].join('\n');
writeFileSync(`docs/measurements/LIGHTHOUSE-${TAG}.md`, md);
console.log(md);
