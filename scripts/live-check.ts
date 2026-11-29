/**
 * Opens the deployed demo in a fresh browser context at 320, 390, 768 and 1440 px (no stored service worker, so an old
 * build cannot be served), and checks the core path with no console errors and no failed requests. Payments use the offline
 * simulator, and both gateway hosts are blocked, so nothing is sent to any gateway.
 * Run: `MAJI_URL=https://victor-wambua.github.io/maji-pay npm run live-check`. Writes docs/measurements/LIVE.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const BASE = (process.env.MAJI_URL ?? 'https://victor-wambua.github.io/maji-pay').replace(/\/$/, '');
const launchOptions = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const browser = await chromium.launch(launchOptions);
mkdirSync('docs/screenshots/live', { recursive: true });
const rows: string[] = [];
let failures = 0;

for (const width of [320, 390, 768, 1440]) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 800 : 900 },
    serviceWorkers: 'block',
  });
  const problems: string[] = [];
  const hosts = new Set<string>();
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    hosts.add(url.host);
    if (url.host.endsWith('workers.dev')) return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()} ${r.url()}`));
  const steps: string[] = [];
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    await page
      .getByRole('heading', { level: 1, name: 'Water bills, from the meter to the M-Pesa receipt' })
      .waitFor();
    steps.push('home');
    await page.screenshot({ path: `docs/screenshots/live/home-${width}.png` });
    await page.goto(`${BASE}/#/pay`);
    await page.getByRole('button', { name: 'Fill in the sample account' }).click();
    await page.getByRole('button', { name: 'Open my account' }).click();
    await page.getByRole('heading', { level: 1, name: 'Your account' }).waitFor({ timeout: 60_000 });
    await page.getByLabel('Offline simulator').check();
    await page.getByRole('button', { name: 'Send the prompt' }).click();
    await page.getByRole('heading', { name: 'Payment received' }).waitFor({ timeout: 30_000 });
    steps.push('customer pays (simulator)');
    await page.screenshot({ path: `docs/screenshots/live/customer-paid-${width}.png` });
    await page.goto(`${BASE}/#/signin?role=treasurer`);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Sign out' }).waitFor({ timeout: 60_000 });
    await page.getByText(/The books agree/).waitFor();
    steps.push('dashboard, books agree');
    await page.screenshot({ path: `docs/screenshots/live/dashboard-${width}.png` });
    await page.goto(`${BASE}/#/signin?role=reader`);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { level: 1, name: 'Your routes' }).waitFor({ timeout: 60_000 });
    steps.push('reader routes');
    await page.screenshot({ path: `docs/screenshots/live/reader-${width}.png` });
    const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, w: window.innerWidth }));
    if (o.s > o.w) problems.push(`sideways scroll ${o.s} > ${o.w}`);
    const build = await page.evaluate(() =>
      [...document.scripts]
        .map((s) => s.src)
        .filter((s) => /assets\//.test(s))
        .join(' '),
    );
    steps.push(`build ${build.replace(/.*assets\//, '').slice(0, 24)}`);
  } catch (e) {
    problems.push(`step failed after [${steps.join(', ')}]: ${(e as Error).message.split('\n')[0]}`);
  }
  if (problems.length) failures++;
  rows.push(
    `| ${width} | ${steps.join('; ')} | ${[...hosts].sort().join(', ')} | ${problems.length ? problems.join(' ; ') : 'none'} |`,
  );
  await context.close();
}
await browser.close();
const md = [
  '# Live check',
  '',
  `Run by \`npm run live-check\` against ${BASE}/ in a fresh Chromium context per width (no service worker, no stored data). Gateway hosts blocked; payments used the offline simulator.`,
  '',
  '| Width | Steps completed | Hosts contacted | Problems |',
  '|---|---|---|---|',
  ...rows,
  '',
].join('\n');
writeFileSync('docs/measurements/LIVE.md', md);
console.log(md);
if (failures) process.exit(1);
