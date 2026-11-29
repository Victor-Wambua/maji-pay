import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { sampleStatement } from '../src/shared/sampleStatement.ts';
import { billMonth, Client, fixture, payAccount, T0 } from './helpers.ts';

/** A walk through the main flows by HTTP, the way the page does it, as each role. */
describe('the customer’s journey over HTTP', () => {
  test('sign in, see the bill, pay by the simulator, poll to a receipt, report a fault, open a dispute', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 });
    const c = new Client(f);
    assert.equal((await c.customerSignIn('KJ-0101', '0000')).status, 401);
    assert.equal((await c.customerSignIn('KJ-0101', '0700000101')).status, 200);
    assert.equal((await c.get('/api/customer/session')).json.data.customer.name, 'Anna Test');
    const ov = (await c.get('/api/customer/overview')).json.data;
    assert.equal(ov.balance, 680);
    const billId = ov.bills[0].id;
    const bill = (await c.get(`/api/customer/bills/${billId}`)).json.data;
    assert.equal(bill.total, 680);
    assert.equal(bill.customerName, '');
    const started = await c.post('/api/customer/payments', {
      amount: 680,
      phone: '0712000111',
      provider: 'simulator',
      createKey: 'http-key-000001',
    });
    assert.equal(started.status, 202);
    const id = started.json.data.id as string;
    f.clock.advance(4_000);
    const done = (await c.get(`/api/customer/payments/${id}`)).json.data;
    assert.equal(done.state, 'recorded');
    const receipt = (await c.get(`/api/customer/receipts/${done.receiptNumber}`)).json.data;
    assert.equal(receipt.amount, 680);
    assert.equal(receipt.balanceAfter, 0);
    assert.equal((await c.get('/api/customer/payments')).json.data.length, 1);
    assert.equal((await c.get('/api/customer/statement')).json.data.length, 2);
    assert.equal(
      (await c.post('/api/customer/faults', { kind: 'leak', description: 'Dripping tap at the gate' }))
        .status,
      201,
    );
    assert.equal(
      (await c.post('/api/customer/disputes', { billId, note: 'Use looks too high to me' })).status,
      201,
    );
    assert.equal((await c.post(`/api/customer/payments/${id}/retry`, { phone: '0712000111' })).status, 200);
    assert.equal((await c.post('/api/customer/logout')).status, 200);
    assert.equal((await c.get('/api/customer/overview')).status, 401);
    f.close();
  });
});

describe('the office over HTTP', () => {
  test('reader keys a round; treasurer reviews, bills, imports the sample statement, resolves an exception; manager closes the month', async () => {
    const f = await fixture();
    const reader = new Client(f);
    await reader.signIn('reader');
    assert.equal((await reader.get('/api/routes')).json.data.length, 2);
    const round = (await reader.get('/api/routes/1/round')).json.data;
    for (const m of round.meters) {
      const r = await reader.post('/api/readings', { meterId: m.meterId, value: m.previousValue + 5 });
      assert.equal(r.status, 201);
    }
    const estimate = await reader.post('/api/readings/estimate', {
      meterId: f.meter['KJ-0201'],
      reason: 'no_access',
    });
    assert.equal(estimate.status, 409); // no history to estimate from
    assert.equal(
      (await reader.post('/api/readings', { meterId: f.meter['KJ-0201'], value: 405 })).status,
      201,
    );
    assert.equal((await reader.post('/api/routes/1/submit')).status, 200);
    assert.equal((await reader.post('/api/routes/2/submit')).status, 200);
    assert.equal((await reader.post('/api/production', { value: 100 })).status, 200);
    assert.equal(
      (await reader.post('/api/faults', { kind: 'leak', zoneId: 1, description: 'Leaking valve' })).status,
      201,
    );

    const t = new Client(f);
    await t.signIn('treasurer');
    assert.equal((await t.get('/api/review')).json.data.ready, true);
    assert.equal((await t.post('/api/bills/run')).status, 201);
    const bills = (await t.get('/api/bills')).json.data;
    assert.equal(bills.bills.length, 4);
    assert.equal(bills.run.bills, 4);
    assert.equal((await t.get('/api/bills/1')).json.data.customerName.length > 0, true);
    assert.equal((await t.get('/api/dashboard')).json.data.figures.billed, bills.run.totalBilled);
    assert.equal((await t.get('/api/customers?q=anna')).json.data.length, 1);
    assert.equal((await t.get('/api/customers/1')).status, 200);
    assert.equal((await t.get('/api/tariff-words')).status, 200);
    assert.equal((await t.get('/api/structure')).json.data.routes.length, 2);

    const imp = await t.post('/api/imports', { filename: 'sample.csv', text: sampleStatement(T0) });
    assert.equal(imp.status, 201);
    const ex = (await t.get('/api/exceptions')).json.data as { id: number; kind: string }[];
    assert.ok(ex.length > 0);
    const unmatched = ex.find((e) => e.kind === 'unmatched_account') as { id: number };
    assert.equal(
      (await t.post(`/api/exceptions/${unmatched.id}/resolve`, { connectionId: f.conn['KJ-0101'] })).status,
      200,
    );
    const invalid = ex.find((e) => e.kind === 'invalid_row') as { id: number };
    assert.equal(
      (await t.post(`/api/exceptions/${invalid.id}/dismiss`, { note: 'Customer pays whole shillings' }))
        .status,
      200,
    );
    assert.equal((await t.get('/api/imports')).json.data.length, 1);
    assert.equal((await t.get(`/api/imports/1/rows`)).status, 200);
    assert.equal((await t.get('/api/payments')).status, 200);
    assert.equal((await t.get('/api/receipts/1')).status, 200);
    assert.equal((await t.get('/api/reminders')).status, 200);
    assert.equal((await t.get('/api/disconnections')).status, 200);
    assert.equal((await t.get('/api/faults')).json.data.length, 1);
    assert.equal((await t.post('/api/faults/1/resolve', { resolution: 'Valve replaced' })).status, 200);
    const csv = await f.app.request('http://maji.test/api/reports/arrears.csv', {
      headers: { 'x-maji-cookie': '' },
    });
    assert.equal(csv.status, 401);

    const adj = await t.post('/api/adjustments', {
      connectionId: f.conn['KJ-0101'],
      direction: 'credit',
      kind: 'correction',
      amount: 20,
      reason: 'Water office error',
    });
    assert.equal(adj.status, 201);
    assert.equal((await t.get('/api/adjustments')).json.data.length, 1);
    assert.equal((await t.get('/api/disputes')).status, 200);

    const m = new Client(f);
    await m.signIn('manager');
    assert.equal(
      (
        await m.post(`/api/adjustments/${adj.json.data.id}/decision`, {
          decision: 'approve',
          note: 'Checked',
        })
      ).status,
      200,
    );
    assert.equal((await m.get('/api/period')).json.data.canClose, true);
    assert.equal((await m.post('/api/period/close')).status, 200);
    assert.equal((await m.get('/api/audit')).json.data.intact, true);
    assert.equal((await m.get('/api/ledger/verify')).json.data.balanced, true);
    assert.equal((await m.get('/api/customers/1/export')).status, 200);
    const csv2 = await m.get('/api/reports/arrears.csv');
    assert.equal(csv2.status, 200);
    assert.equal(
      (
        await m.post('/api/customers', {
          name: 'Newcomer',
          phone: '0711000111',
          routeId: 1,
          landmark: 'Plot 30',
          meterNo: 'MW-5555',
          openingReading: 3,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await m.put('/api/tariff', {
          name: 'New year',
          standing: 130,
          reconnectionFee: 500,
          dueDays: 14,
          graceDays: 7,
          disconnectThreshold: 500,
          bands: [
            { upTo: 6, rate: 40 },
            { upTo: 20, rate: 80 },
            { upTo: null, rate: 130 },
          ],
        })
      ).status,
      201,
    );
    assert.equal((await m.post('/api/auth/logout')).status, 200);
    assert.equal((await m.get('/api/audit')).status, 401);
    f.close();
  });

  test('disconnection decisions and a dispute over HTTP', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 });
    payAccount(f, 'KJ-0102', 680);
    f.clock.advance(40 * 86_400_000);
    const m = new Client(f);
    await m.signIn('manager');
    const v = (await m.get('/api/disconnections')).json.data;
    assert.equal(v.candidates.length, 3);
    const id = v.candidates[0].connectionId;
    assert.equal(
      (await m.post(`/api/disconnections/${id}/defer`, { days: 7, note: 'Paying next week' })).status,
      200,
    );
    const id2 = v.candidates[1].connectionId;
    assert.equal(
      (await m.post(`/api/disconnections/${id2}/approve`, { note: 'Two bills unpaid' })).status,
      200,
    );
    assert.equal((await m.post(`/api/disconnections/${id2}/reconnect`, { note: 'Too early' })).status, 409);
    const d = await m.post('/api/disputes', { billId: 1, note: 'Customer asks about use' });
    assert.equal(d.status, 201);
    assert.equal(
      (
        await m.post(`/api/disputes/${d.json.data.id}/resolve`, {
          outcome: 'no_change',
          note: 'Meter checked',
        })
      ).status,
      200,
    );
    f.close();
  });
});
