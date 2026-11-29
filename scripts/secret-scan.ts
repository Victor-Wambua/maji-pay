/**
 * A small secret scan over every tracked file: private keys, cloud and chat tokens, GitHub tokens, payment secret
 * keys and assignments of long values to names like secret, token or password. The one allowed exception is the
 * owner's PUBLISHABLE demo key (`pk_...`), which is public by design and capped by the gateway.
 * Run: `npm run secret-scan`. Exits 1 on any finding.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const SKIP = /\.(png|jpg|jpeg|gif|webp|ico|pdf|wasm|woff2?|zip)$|package-lock\.json$/;
const PATTERNS: [string, RegExp][] = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['secret API key', /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['bearer token literal', /Bearer\s+(?!pk_)[A-Za-z0-9._-]{30,}/],
  [
    'named secret assignment',
    /\b(?:secret|token|password|passwd|api[_-]?key|private[_-]?key)\w*\s*[:=]\s*['"][A-Za-z0-9+/_=-]{20,}['"]/i,
  ],
];
let found = 0;
for (const f of files) {
  if (SKIP.test(f)) continue;
  const text = readFileSync(f, 'utf8');
  for (const [name, re] of PATTERNS) {
    const m = re.exec(text);
    if (m) {
      found++;
      const line = text.slice(0, m.index).split('\n').length;
      console.log(`${f}:${line}: ${name}`);
    }
  }
}
console.log(`${files.length} files scanned, ${found} finding(s)`);
if (found) process.exit(1);
