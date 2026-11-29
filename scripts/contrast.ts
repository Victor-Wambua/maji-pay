/**
 * Computes WCAG 2.2 contrast ratios for every text, link, status and UI pair the stylesheet uses, in both themes,
 * straight from src/web/styles/tokens.css. Text needs 4.5:1; UI parts and the focus ring need 3:1.
 * Run: `npm run contrast`. Writes docs/measurements/CONTRAST.md and exits 1 when any pair falls short.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const css = readFileSync('src/web/styles/tokens.css', 'utf8');

function block(selector: RegExp): Record<string, string> {
  const m = selector.exec(css);
  if (!m) throw new Error(`no block for ${selector}`);
  const out: Record<string, string> = {};
  for (const [, k, v] of (m[1] as string).matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g))
    out[k as string] = v as string;
  return out;
}

const light = block(/:root\s*\{([\s\S]*?)\n\}/);
const dark = block(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/);

const lin = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
function lum(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
const ratio = (a: string, b: string): number => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

type Pair = { what: string; fg: string; bg: string; need: number };
const text = 4.5;
const ui = 3;
const pairs: Pair[] = [
  { what: 'body text on page', fg: 'ink', bg: 'bg', need: text },
  { what: 'body text on surface', fg: 'ink', bg: 'surface', need: text },
  { what: 'body text on raised surface', fg: 'ink', bg: 'surface-2', need: text },
  { what: 'muted text on page', fg: 'ink-2', bg: 'bg', need: text },
  { what: 'muted text on surface', fg: 'ink-2', bg: 'surface', need: text },
  { what: 'muted text on raised surface', fg: 'ink-2', bg: 'surface-2', need: text },
  { what: 'text on the demo banner', fg: 'ink', bg: 'banner-bg', need: text },
  { what: 'link on page', fg: 'link', bg: 'bg', need: text },
  { what: 'link on surface', fg: 'link', bg: 'surface', need: text },
  { what: 'link on the demo banner', fg: 'link', bg: 'banner-bg', need: text },
  { what: 'primary button text on accent', fg: 'accent-ink', bg: 'accent', need: text },
  { what: 'outline button text on page', fg: 'accent', bg: 'bg', need: text },
  { what: 'outline button text on hover', fg: 'accent', bg: 'accent-soft', need: text },
  { what: 'current menu item text on accent tint', fg: 'ink', bg: 'accent-soft', need: text },
  { what: 'error text on page', fg: 'danger', bg: 'bg', need: text },
  { what: 'error text on surface', fg: 'danger', bg: 'surface', need: text },
  { what: 'text on error alert', fg: 'ink', bg: 'danger-soft', need: text },
  { what: 'text on warning alert', fg: 'ink', bg: 'warn-soft', need: text },
  { what: 'text on success alert', fg: 'ink', bg: 'ok-soft', need: text },
  { what: 'status "ok" on page', fg: 'ok', bg: 'bg', need: text },
  { what: 'status "warn" on page', fg: 'warn', bg: 'bg', need: text },
  { what: 'status "bad" on page', fg: 'danger', bg: 'bg', need: text },
  { what: 'status "ok" in a table row', fg: 'ok', bg: 'surface', need: text },
  { what: 'update bar text', fg: 'accent-ink', bg: 'accent', need: text },
  { what: 'field border on page (UI part)', fg: 'rule-strong', bg: 'bg', need: ui },
  { what: 'field border on surface (UI part)', fg: 'rule-strong', bg: 'surface', need: ui },
  { what: 'error border on page (UI part)', fg: 'danger', bg: 'bg', need: ui },
  { what: 'focus ring on page', fg: 'focus', bg: 'bg', need: ui },
  { what: 'focus ring on surface', fg: 'focus', bg: 'surface', need: ui },
  { what: 'focus ring on the demo banner', fg: 'focus', bg: 'banner-bg', need: ui },
  { what: 'progress bar fill on its track', fg: 'accent', bg: 'surface-2', need: ui },
];

const rows: string[] = [];
let failures = 0;
for (const [name, theme] of [
  ['Light', light],
  ['Dark', dark],
] as const) {
  for (const p of pairs) {
    const fg = theme[p.fg];
    const bg = theme[p.bg];
    if (!fg || !bg) throw new Error(`missing token for ${p.what}: ${p.fg}/${p.bg}`);
    const r = ratio(fg, bg);
    const ok = r >= p.need;
    if (!ok) failures++;
    rows.push(
      `| ${name} | ${p.what} | \`${fg}\` on \`${bg}\` | ${r.toFixed(2)} | ${p.need} | ${ok ? 'Pass' : 'FAIL'} |`,
    );
  }
}
const md = [
  '# Contrast, computed',
  '',
  'Ratios are computed by `npm run contrast` from the colour tokens in `src/web/styles/tokens.css` (WCAG 2.2 relative luminance).',
  'Text needs 4.5:1 and UI parts and the focus ring 3:1. A status is never shown by colour alone: each also has a word and a shape.',
  '',
  `Pairs checked: ${rows.length}. Failures: **${failures}**.`,
  '',
  '| Theme | Pair | Colours | Ratio | Needed | Result |',
  '|---|---|---|---|---|---|',
  ...rows,
  '',
].join('\n');
mkdirSync('docs/measurements', { recursive: true });
writeFileSync('docs/measurements/CONTRAST.md', md);
const lowest = rows.map((r) => Number(r.split('|')[4])).sort((a, b) => a - b)[0];
console.log(`pairs: ${rows.length}, failures: ${failures}, lowest ratio: ${lowest}`);
if (failures) process.exit(1);
