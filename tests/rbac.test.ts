import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { billMonth, Client, fixture, payAccount, type Fixture } from './helpers.ts';
import { requestAdjustment } from '../src/server/services/adjustments.ts';

type Role = 'reader' | 'treasurer' | 'manager' | 'viewer';
const ALL: Role[] = ['reader', 'treasurer', 'manager', 'viewer'];
const OFFICE: Role[] = ['treasurer', 'manager'];
const FIELD: Role[] = ['reader', 'treasurer', 'manager'];
const SEE: Role[] = ['treasurer', 'manager', 'viewer'];

/** Every staff endpoint, with the roles that may use it. A role not listed must get 403 and a listed one must not. */
const MATRIX: [string, string, Role[], unknown?][] = [
  ['GET', '/api/routes', FIELD],
  ['GET', '/api/routes/1/round', FIELD],
  ['POST', '/api/routes/1/submit', FIELD],
  ['POST', '/api/readings', FIELD, { meterId: 1, value: 1 }],
  ['POST', '/api/readings/estimate', FIELD, { meterId: 1, reason: 'no_access' }],
  [
    'POST',
    '/api/readings/replace-meter',
    FIELD,
    { meterId: 1, finalReading: 1, newMeterNo: 'X', openingReading: 0, reason: 'Stopped' },
  ],
  ['POST', '/api/readings/correct', OFFICE, { meterId: 1, value: 1, reason: 'Misread digit' }],
  ['GET', '/api/production', FIELD],
  ['POST', '/api/production', FIELD, { value: 5 }],
  ['GET', '/api/faults', ALL],
  ['POST', '/api/faults', FIELD, { kind: 'leak', zoneId: 1, description: 'Water on the road' }],
  ['POST', '/api/faults/1/resolve', OFFICE, { resolution: 'Fixed' }],
  ['GET', '/api/review', OFFICE],
  ['POST', '/api/readings/1/review', OFFICE, { note: 'Checked' }],
  ['POST', '/api/bills/run', OFFICE],
  ['GET', '/api/bills', OFFICE],
  ['GET', '/api/bills/1', SEE],
  ['GET', '/api/dashboard', SEE],
  ['GET', '/api/counts', OFFICE],
  ['GET', '/api/structure', SEE],
  ['GET', '/api/tariff-words', SEE],
  ['GET', '/api/customers', OFFICE],
  ['GET', '/api/customers/1', OFFICE],
  ['GET', '/api/customers/1/export', ['manager']],
  [
    'POST',
    '/api/customers',
    OFFICE,
    {
      name: 'X Y',
      phone: '0711000111',
      routeId: 1,
      landmark: 'Plot 9',
      meterNo: 'MW-777',
      openingReading: 1,
    },
  ],
  ['POST', '/api/customers/1/erase', ['manager']],
  ['POST', '/api/customers/1/close', ['manager']],
  ['PUT', '/api/tariff', ['manager'], { name: 'X' }],
  ['GET', '/api/payments', OFFICE],
  ['GET', '/api/receipts/1', SEE],
  ['GET', '/api/exceptions', SEE],
  ['GET', '/api/imports', SEE],
  ['GET', '/api/imports/1/rows', OFFICE],
  ['POST', '/api/imports', OFFICE, { filename: 'a.csv', text: 'x' }],
  ['POST', '/api/exceptions/1/resolve', OFFICE, { connectionId: 1 }],
  ['POST', '/api/exceptions/1/park', OFFICE, { note: 'Tracing the payer' }],
  ['POST', '/api/exceptions/1/dismiss', OFFICE, { note: 'Nothing to record' }],
  ['GET', '/api/adjustments', SEE],
  [
    'POST',
    '/api/adjustments',
    OFFICE,
    { connectionId: 1, direction: 'credit', kind: 'correction', amount: 1, reason: 'Office error' },
  ],
  ['POST', '/api/adjustments/1/decision', ['manager'], { decision: 'reject', note: 'No' }],
  ['GET', '/api/disputes', OFFICE],
  ['POST', '/api/disputes', OFFICE, { billId: 1, note: 'A question' }],
  ['POST', '/api/disputes/1/resolve', OFFICE, { outcome: 'no_change', note: 'Checked' }],
  ['GET', '/api/disconnections', OFFICE],
  ['POST', '/api/disconnections/1/approve', ['manager'], { note: 'Approved' }],
  ['POST', '/api/disconnections/1/defer', ['manager'], { days: 7, note: 'Waiting' }],
  ['POST', '/api/disconnections/1/reconnect', ['manager'], { note: 'Reconnect' }],
  ['GET', '/api/reminders', OFFICE],
  ['GET', '/api/period', SEE],
  ['POST', '/api/period/close', ['manager']],
  ['GET', '/api/reports/arrears.csv', OFFICE],
  ['GET', '/api/audit', ['manager']],
  ['GET', '/api/ledger/verify', SEE],
];

async function signedIn(f: Fixture, role: Role): Promise<Client> {
  const c = new Client(f);
  await c.signIn(role);
  return c;
}

describe('role checks on every endpoint (never only in the interface)', () => {
  test('the table covers every staff route the app declares', async () => {
    const f = await fixture();
    const { createApp } = await import('../src/server/http/app.ts');
    const app = createApp({ ctx: f.ctx });
    const declared = (app.routes as { method: string; path: string }[])
      .filter(
        (r) =>
          r.path.startsWith('/api/') && !/^\/api\/(auth|customer|health)/.test(r.path) && r.method !== 'ALL',
      )
      .map((r) => `${r.method} ${r.path.replace(/:[a-z]+/g, '1')}`);
    const covered = new Set(MATRIX.map(([m, p]) => `${m} ${p}`));
    const missing = [...new Set(declared)].filter((d) => !covered.has(d));
    assert.deepEqual(missing, [], `endpoints missing from the role matrix: ${missing.join(', ')}`);
    f.close();
  });

  for (const role of ALL) {
    test(`${role}: refused (403) where not allowed, never refused where allowed`, async () => {
      const f = await fixture();
      billMonth(f, { 'KJ-0101': 5 });
      requestAdjustment(f.ctx, f.treasurer, {
        connectionId: f.conn['KJ-0101'],
        direction: 'credit',
        kind: 'correction',
        amount: 10,
        reason: 'Seed a request',
      });
      payAccount(f, 'KJ-0101', 100);
      const c = await signedIn(f, role);
      const bad: string[] = [];
      for (const [method, path, allowed, body] of MATRIX) {
        const r = await c.request(method, path, body ?? (method === 'GET' ? undefined : {}));
        const mayUse = allowed.includes(role);
        if (!mayUse && r.status !== 403) bad.push(`${role} ${method} ${path} -> ${r.status} (wanted 403)`);
        if (mayUse && (r.status === 403 || r.status === 401))
          bad.push(`${role} ${method} ${path} -> ${r.status} (should be allowed)`);
      }
      assert.deepEqual(bad, []);
      f.close();
    });
  }

  test('with no session every staff endpoint answers 401', async () => {
    const f = await fixture();
    const c = new Client(f);
    for (const [method, path, , body] of MATRIX) {
      const r = await c.request(method, path, body ?? (method === 'GET' ? undefined : {}));
      assert.equal(r.status, 401, `${method} ${path}`);
    }
    f.close();
  });

  test('a customer session cannot use staff endpoints, and a staff session cannot use customer ones', async () => {
    const f = await fixture();
    const cust = new Client(f);
    assert.equal((await cust.customerSignIn('KJ-0101', '0700000101')).status, 200);
    for (const [method, path, , body] of MATRIX.slice(0, 12)) {
      const r = await cust.request(method, path, body ?? (method === 'GET' ? undefined : {}));
      assert.equal(r.status, 401, `${method} ${path}`);
    }
    const staff = await signedIn(f, 'manager');
    for (const path of ['/api/customer/overview', '/api/customer/statement', '/api/customer/payments']) {
      assert.equal((await staff.get(path)).status, 401, path);
    }
    f.close();
  });

  test('a reader’s route list shows account numbers, meter numbers and plots, and no names, phones or balances', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    const c = await signedIn(f, 'reader');
    const text = JSON.stringify((await c.get('/api/routes/1/round')).json);
    assert.doesNotMatch(text, /Anna|Ben|Cy|0700|balance|phone/i);
    assert.match(text, /KJ-0101/);
    assert.match(text, /MW-0001/);
    f.close();
  });

  test('the committee viewer’s pages carry no customer names or phone numbers', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 50 });
    const c = await signedIn(f, 'viewer');
    const text = JSON.stringify([
      (await c.get('/api/dashboard')).json,
      (await c.get('/api/exceptions')).json,
      (await c.get('/api/bills/1')).json,
    ]);
    assert.doesNotMatch(text, /Anna|Ben|Cy Test|Di Test|0700/);
    f.close();
  });
});
