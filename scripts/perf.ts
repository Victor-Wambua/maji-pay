/**
 * Lab performance run on a mobile profile: 412x823 viewport, CPU throttled 4x, network "Slow 4G" (1.6 Mbit/s down,
 * 750 kbit/s up, 150 ms round trip, the same numbers Lighthouse uses). Reports, as medians of 3 runs:
 * bytes on the wire (gzip -9 of each response, what a gzip-capable host would send), JavaScript size, LCP, CLS,
 * the worst event latency (a lab proxy for INP) and how long the database takes to start.
 *
 * Usage: `npm run perf` (against a local preview) or `MAJI_URL=https://victor-wambua.github.io/maji-pay npm run perf`.
 * Writes docs/measurements/perf.json and docs/measurements/PERF.md. Lab numbers are not field numbers.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { BASE, ensureServer } from './serve.ts';

/** Local and live runs write to different files, so one does not overwrite the other. */
const TAG = /127\.0\.0\.1|localhost/.test(BASE) ? 'local' : 'live';

const RUNS = 3;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number;
const kb = (n: number) => Math.round((n / 1024) * 10) / 10;

interface Run {
  totalGz: number;
  jsGz: number;
  shellJsGz: number;
  wasmGz: number;
  requests: number;
  hosts: string[];
  lcp: number;
  cls: number;
  ready: number;
  signedIn: number;
  inp: number;
  marks: Record<string, number>;
}

const INIT = `
  window.__perf = { lcp: 0, cls: 0, inp: 0 };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__perf.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.inp = Math.max(window.__perf.inp, e.duration); }).observe({ type: 'event', durationThreshold: 16, buffered: true });
`;

async function once(scenario: 'landing' | 'office'): Promise<Run> {
  const launchOptions = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
  const browser = await chromium.launch(launchOptions);
  const context = await browser.newContext({
    viewport: { width: 412, height: 823 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await page.addInitScript(INIT);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  const sizes: { url: string; gz: number; type: string }[] = [];
  page.on('response', async (r) => {
    try {
      const body = await r.body();
      sizes.push({
        url: r.url(),
        gz: gzipSync(body, { level: 9 }).length,
        type: r.headers()['content-type'] ?? '',
      });
    } catch {
      /* a redirect or an aborted request has no body */
    }
  });

  const started = Date.now();
  if (scenario === 'landing') {
    await page.goto(`${BASE}/#/`, { waitUntil: 'load' });
    await page.getByRole('heading', { level: 1 }).waitFor();
  } else {
    await page.goto(`${BASE}/#/signin?role=treasurer`, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ timeout: 120_000 });
  }
  const ready = Date.now() - started;
  let signedIn = 0;
  if (scenario === 'landing') await page.waitForTimeout(2500);

  if (scenario === 'office') {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Sign out' }).waitFor({ timeout: 120_000 });
    signedIn = Date.now() - started;
    await page
      .getByRole('link', { name: 'Customers' })
      .click()
      .catch(() => undefined);
    await page
      .getByRole('button', { name: 'Menu' })
      .click({ timeout: 2000 })
      .catch(() => undefined);
    await page.waitForTimeout(800);
  }

  const m = await page.evaluate(() => {
    const perf = (window as unknown as { __perf: { lcp: number; cls: number; inp: number } }).__perf;
    const marks: Record<string, number> = {};
    for (const e of performance.getEntriesByType('mark'))
      if (e.name.startsWith('maji:')) marks[e.name] = Math.round(e.startTime);
    return { ...perf, marks };
  });
  await browser.close();

  const files = sizes.filter((s) => s.url.startsWith(BASE));
  const js = files.filter((s) => /\.js(\?|$)/.test(s.url));
  const wasm = files.filter((s) => /\.wasm/.test(s.url));
  const sum = (xs: { gz: number }[]) => xs.reduce((a, x) => a + x.gz, 0);
  return {
    totalGz: sum(sizes),
    jsGz: sum(js),
    // The shell is the entry chunk. Lazy view chunks and the database runtime load only when a view needs them.
    shellJsGz: sum(js.filter((s) => /\/index-[^/]*\.js/.test(s.url))),
    wasmGz: sum(wasm),
    requests: sizes.length,
    hosts: [...new Set(sizes.map((s) => new URL(s.url).host))],
    lcp: Math.round(m.lcp),
    cls: Math.round(m.cls * 1000) / 1000,
    ready,
    signedIn,
    inp: Math.round(m.inp),
    marks: m.marks,
  };
}

const stop = await ensureServer();
const out: Record<string, Run & { runs: number }> = {};
for (const scenario of ['landing', 'office'] as const) {
  const runs: Run[] = [];
  for (let i = 0; i < RUNS; i++) runs.push(await once(scenario));
  const med = <K extends keyof Run>(k: K) => median(runs.map((r) => r[k] as number));
  out[scenario] = {
    runs: RUNS,
    totalGz: med('totalGz'),
    jsGz: med('jsGz'),
    shellJsGz: med('shellJsGz'),
    wasmGz: med('wasmGz'),
    requests: med('requests'),
    hosts: runs[0]?.hosts ?? [],
    lcp: med('lcp'),
    cls: Math.max(...runs.map((r) => r.cls)),
    ready: med('ready'),
    signedIn: med('signedIn'),
    inp: med('inp'),
    marks: runs[1]?.marks ?? {},
  };
}
stop();

mkdirSync('docs/measurements', { recursive: true });
writeFileSync(
  `docs/measurements/perf-${TAG}.json`,
  JSON.stringify(
    { base: BASE, profile: 'mobile 412x823, CPU 4x, Slow 4G (1.6 Mbit/s, 150 ms), cache disabled', out },
    null,
    2,
  ) + '\n',
);
const row = (name: string, r: Run & { runs: number }) =>
  `| ${name} | ${kb(r.totalGz)} KB | ${kb(r.shellJsGz)} KB | ${kb(r.jsGz)} KB | ${kb(r.wasmGz)} KB | ${r.requests} | ${(r.lcp / 1000).toFixed(2)} s | ${r.cls} | ${r.inp} ms | ${(r.ready / 1000).toFixed(1)} s | ${r.signedIn ? (r.signedIn / 1000).toFixed(1) + ' s' : ''} |`;
const md = [
  '# Performance (lab)',
  '',
  `Measured by \`npm run perf\` against ${BASE}. Profile: mobile 412x823, CPU throttled 4x, Slow 4G (1.6 Mbit/s down, 150 ms round trip), cache off. Median of ${RUNS} runs (CLS is the worst run). These are lab numbers, not field data.`,
  'Sizes are gzip -9 of each response body (what a gzip-capable host sends). The "shell JS" column is the entry chunk only.',
  '',
  '| Scenario | Total transfer | Shell JS | All JS loaded | SQLite WASM | Requests | LCP | CLS | Worst event (INP proxy) | Ready |',
  '|---|---|---|---|---|---|---|---|---|---|',
  row('Landing page, first load', out.landing as Run & { runs: number }),
  row(
    'Sign in as the treasurer, first load (loads the database engine)',
    out.office as Run & { runs: number },
  ),
  '',
  `Hosts contacted: ${[...new Set([...(out.landing?.hosts ?? []), ...(out.office?.hosts ?? [])])].join(', ')}.`,
  `Database start marks (ms since navigation, office run): ${JSON.stringify(out.office?.marks)}.`,
  '',
].join('\n');
writeFileSync(`docs/measurements/PERF-${TAG}.md`, md);
console.log(md);
