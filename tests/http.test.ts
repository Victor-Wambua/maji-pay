import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createApp, SECURITY_HEADERS } from '../src/server/http/app.ts';
import { Client, fixture } from './helpers.ts';

describe('HTTP: headers, CSRF, bodies, errors', () => {
  test('every answer carries the security headers and a request id', async () => {
    const f = await fixture();
    const r = await new Client(f).get('/api/health');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) assert.equal(r.headers.get(k), v, k);
    assert.match(r.headers.get('x-request-id') ?? '', /^[0-9a-f]{12}$/);
    assert.match(SECURITY_HEADERS['Content-Security-Policy'] as string, /script-src 'self'/);
    assert.doesNotMatch(SECURITY_HEADERS['Content-Security-Policy'] as string, /unsafe-inline|unsafe-eval/);
    f.close();
  });

  test('a state change without the app header is refused, and without the session’s CSRF token too', async () => {
    const f = await fixture();
    const c = new Client(f);
    await c.signIn('treasurer');
    const noHeader = await c.request('POST', '/api/bills/run', {}, { 'x-requested-with': '' });
    assert.equal(noHeader.status, 403);
    const csrf = c.csrf;
    c.csrf = 'wrong';
    assert.equal((await c.post('/api/bills/run')).status, 403);
    c.csrf = '';
    assert.equal((await c.post('/api/bills/run')).status, 403);
    c.csrf = csrf;
    assert.notEqual((await c.post('/api/bills/run')).status, 403);
    f.close();
  });

  test('a request body above the limit is refused before it is read as JSON', async () => {
    const f = await fixture({ cfg: { maxBodyBytes: 200 } });
    const c = new Client(f);
    await c.signIn('treasurer');
    const r = await c.post('/api/imports', { filename: 'a.csv', text: 'x'.repeat(500) });
    assert.equal(r.status, 413);
    f.close();
  });

  test('a body that is not a JSON object is refused', async () => {
    const f = await fixture();
    const c = new Client(f);
    for (const raw of ['not json', '[1,2]', '"text"', '5']) {
      const res = await f.app.request('http://maji.test/api/auth/login', {
        method: 'POST',
        headers: { 'x-requested-with': 'maji-pay', 'content-type': 'application/json' },
        body: raw,
      });
      assert.equal(res.status, 422, raw);
    }
    void c;
    f.close();
  });

  test('errors carry a code and a plain message, never a stack, SQL or a file path', async () => {
    const f = await fixture();
    const c = new Client(f);
    await c.signIn('treasurer');
    f.ctx.db.exec(
      `CREATE TRIGGER boom BEFORE INSERT ON round_submissions BEGIN SELECT RAISE(ABORT, 'secret internal detail at /srv/app.ts line 42'); END`,
    );
    const r = await c.post('/api/routes/1/submit');
    const text = JSON.stringify(r.json);
    assert.ok(r.status >= 400);
    assert.doesNotMatch(text, /secret internal|\/srv|line 42|SELECT|INSERT|at .*\(/);
    assert.ok(r.json.error.code && r.json.error.message);
    f.close();
  });

  test('database refusals are turned into messages a person can act on', async () => {
    const f = await fixture();
    const c = new Client(f);
    await c.signIn('reader');
    const meter = f.meter['KJ-0101'];
    const r = await c.post('/api/readings', { meterId: meter, value: 50 });
    assert.equal(r.status, 422);
    assert.match(r.json.error.message, /lower than the last reading \(100\)/);
    assert.equal(r.json.error.field, 'value');
    f.close();
  });

  test('an unknown address answers 404 in the same shape; ids that are not numbers are refused', async () => {
    const f = await fixture();
    const c = new Client(f);
    await c.signIn('treasurer');
    assert.equal((await c.get('/api/nope')).status, 404);
    assert.equal((await c.get('/api/customers/abc')).status, 422);
    assert.equal((await c.get('/api/customers/-1')).status, 422);
    assert.equal((await c.get('/api/bills?period=2026-13')).status, 422);
    f.close();
  });

  test('the logger line holds a request id, method, path, status and time, and nothing else', async () => {
    const f = await fixture();
    const lines: Record<string, unknown>[] = [];
    const app = createApp({ ctx: f.ctx, cookieMode: 'bridge', log: (l) => lines.push(l) });
    await app.request('http://maji.test/api/auth/login', {
      method: 'POST',
      headers: { 'x-requested-with': 'maji-pay', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'treasurer', pin: '123456' }),
    });
    assert.deepEqual(Object.keys(lines[0] as object).sort(), ['method', 'ms', 'path', 'rid', 'status']);
    assert.doesNotMatch(JSON.stringify(lines), /123456|treasurer/);
    f.close();
  });

  test('cookies: the real transport sets HttpOnly, Secure and SameSite=Strict', async () => {
    const f = await fixture();
    const { createApp: make } = await import('../src/server/http/app.ts');
    const app = make({ ctx: f.ctx, cookieMode: 'http' });
    const res = await app.request('http://maji.test/api/auth/login', {
      method: 'POST',
      headers: { 'x-requested-with': 'maji-pay', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'treasurer', pin: '123456' }),
    });
    const cookie = res.headers.get('set-cookie') ?? '';
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    f.close();
  });

  test('the CSV writer neutralises spreadsheet formulas, and the export needs a session', async () => {
    const f = await fixture();
    const res = await f.app.request('http://maji.test/api/reports/arrears.csv');
    assert.equal(res.status, 401);
    const { toCsv } = await import('../src/domain/csv.ts');
    assert.match(
      toCsv(['n'], [['=HYPERLINK("http://x")'], ['+1'], ['@x'], ['-1']]),
      /'=HYPERLINK.*\r\n'\+1\r\n'@x\r\n'-1/,
    );
    f.close();
  });
});
