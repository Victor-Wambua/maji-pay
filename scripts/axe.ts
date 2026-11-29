/**
 * Runs axe-core on every view of the tour at 320 and 1440 px, in light and dark, and records the result.
 * Fails (exit 1) on any serious or critical violation. Run after a build: `npm run build && npm run axe`.
 * Writes docs/measurements/axe.json and docs/measurements/AXE.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { chromium, type Browser, type Page } from '@playwright/test';
import { FakeGateways } from '../e2e/support/gateway.ts';
import { BASE, ensureServer } from './serve.ts';
import { tour } from './tour.ts';

interface Row {
  view: string;
  width: number;
  scheme: string;
  violations: { id: string; impact: string; help: string; nodes: number }[];
}

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const rows: Row[] = [];

async function scan(page: Page, view: string, width: number, scheme: string): Promise<void> {
  await page.waitForSelector('#page-title');
  await page.waitForTimeout(300);
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  rows.push({
    view,
    width,
    scheme,
    violations: r.violations.map((v) => ({
      id: v.id,
      impact: v.impact ?? 'minor',
      help: v.help,
      nodes: v.nodes.length,
    })),
  });
}

async function run(browser: Browser, width: number, scheme: 'light' | 'dark'): Promise<void> {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width, height: 900 },
    colorScheme: scheme,
  });
  const gw = new FakeGateways();
  await gw.install(context, BASE);
  const page = await context.newPage();
  await tour(page, (name) => scan(page, name, width, scheme));
  await context.close();
}

const stop = await ensureServer();
const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
);
for (const width of [320, 1440])
  for (const scheme of ['light', 'dark'] as const) await run(browser, width, scheme);
await browser.close();
stop();

const serious = rows.flatMap((r) =>
  r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({ ...v, view: r.view, width: r.width, scheme: r.scheme })),
);
const minor = rows.flatMap((r) =>
  r.violations
    .filter((v) => v.impact !== 'serious' && v.impact !== 'critical')
    .map((v) => ({ ...v, view: r.view, width: r.width, scheme: r.scheme })),
);
const views = [...new Set(rows.map((r) => r.view))];

mkdirSync('docs/measurements', { recursive: true });
writeFileSync('docs/measurements/axe.json', JSON.stringify({ tags: TAGS, rows }, null, 2) + '\n');
writeFileSync(
  'docs/measurements/AXE.md',
  [
    '# axe-core results',
    '',
    `Run by \`npm run axe\` (axe-core through @axe-core/playwright, rules ${TAGS.join(', ')}). Every view the tour opens, at 320 and 1440 px, light and dark: ${views.length} views, ${rows.length} scans.`,
    '',
    `- Serious or critical violations: **${serious.length}**`,
    `- Moderate or minor violations: **${minor.length}**`,
    '',
    '## Views scanned',
    '',
    views.map((v) => `- ${v}`).join('\n'),
    '',
    ...(serious.length + minor.length > 0
      ? [
          '## Violations',
          '',
          ...[...serious, ...minor].map(
            (v) =>
              `- ${v.impact}: ${v.id} on ${v.view} (${v.width}, ${v.scheme}): ${v.help} (${v.nodes} nodes)`,
          ),
          '',
        ]
      : ['No violations of any impact.', '']),
    'Automated checks do not replace a screen reader. TalkBack, VoiceOver and NVDA were not run: see docs/ACCEPTANCE.md.',
    '',
  ].join('\n'),
);
console.log(
  `axe: ${rows.length} scans over ${views.length} views, ${serious.length} serious or critical, ${minor.length} minor`,
);
if (serious.length > 0) {
  for (const v of serious)
    console.error(`${v.impact} ${v.id} on ${v.view} (${v.width}, ${v.scheme}): ${v.help}`);
  process.exit(1);
}
