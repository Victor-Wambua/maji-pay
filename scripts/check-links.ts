/**
 * Checks every relative link and image in the repository's Markdown resolves to a file, and that any URL given as
 * arguments answers 200 (with retries, for a deploy that has only just finished).
 * Run: `npm run links` (relative only) or `node scripts/check-links.ts https://victor-wambua.github.io/maji-pay/ ...`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const md = execFileSync('git', ['ls-files', '*.md', '**/*.md'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);
let bad = 0;
let checked = 0;
for (const file of md) {
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const href = (m[1] as string).split('#')[0] as string;
    if (!href || /^(https?:|mailto:|#)/.test(href)) continue;
    checked++;
    const target = join(dirname(file), decodeURIComponent(href));
    if (!existsSync(target)) {
      bad++;
      console.log(`${file}: broken link ${m[1]}`);
    }
  }
}
console.log(`${checked} relative links checked in ${md.length} Markdown files, ${bad} broken`);

for (const url of process.argv.slice(2)) {
  let status = 0;
  for (let i = 0; i < 12 && status !== 200; i++) {
    status = await fetch(url, { redirect: 'follow' }).then(
      (r) => r.status,
      () => 0,
    );
    if (status !== 200) await new Promise((r) => setTimeout(r, 5000));
  }
  console.log(`${status} ${url}`);
  if (status !== 200) bad++;
}
if (bad) process.exit(1);
