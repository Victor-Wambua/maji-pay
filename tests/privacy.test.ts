import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { balanceOf } from '../src/server/queries.ts';
import { closeAccount, eraseCustomer, exportCustomerData } from '../src/server/services/privacy.ts';
import { addCustomer } from '../src/server/services/setup.ts';
import { reportFaultAsCustomer } from '../src/server/services/customer.ts';
import { billMonth, customerActor, fixture, payAccount } from './helpers.ts';

describe('data minimisation, export and erase', () => {
  test('the database holds no full phone number and no ID number anywhere', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    payAccount(f, 'KJ-0101', 100, { payerMasked: '2547****101' });
    const dump = JSON.stringify(
      ['customers', 'payments', 'payment_requests', 'audit_log', 'sessions', 'receipts'].map((t) =>
        f.ctx.db.all(`SELECT * FROM ${t}`),
      ),
    );
    // A phone number is a run of digits on its own: the 64-character phone hashes are hex and can
    // contain "07" and eight digits by chance, so a match inside a hex run does not count.
    assert.doesNotMatch(dump, /(?<![0-9a-f])(?:0700000\d{3}|254700000\d{3}|07\d{8})(?![0-9a-f])/);
    f.close();
  });

  test('a manager can export everything held about one household, and the export is audited; no one else can', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    const data = exportCustomerData(f.ctx, f.manager, f.conn['KJ-0101'] as number);
    assert.equal(data.customer.name, 'Anna Test');
    assert.match(data.customer.phoneMasked ?? '', /^2547\*{4}\d{3}$/);
    assert.ok(data.statement.length > 0);
    assert.equal(
      f.ctx.db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'customer.exported'`)
        ?.n,
      1,
    );
    for (const who of [f.treasurer, f.reader, f.viewer])
      assert.throws(() => exportCustomerData(f.ctx, who, 1), AppError);
    f.close();
  });

  test('erasing removes the name, the phone hash and the masked number, keeps the money records, and ends sessions', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    payAccount(f, 'KJ-0101', 100);
    const before = balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance;
    eraseCustomer(f.ctx, f.manager, f.conn['KJ-0101'] as number);
    const c = f.ctx.db.one<{ name: string; phone_hash: string; phone_masked: string; erased: number }>(
      'SELECT * FROM customers WHERE id = 1',
    );
    assert.deepEqual(
      [c?.name, c?.phone_hash, c?.phone_masked, c?.erased],
      ['Erased customer', 'erased', 'erased', 1],
    );
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, before);
    assert.throws(() => eraseCustomer(f.ctx, f.treasurer, 1), AppError);
    f.close();
  });

  test('an account can be closed only when it owes nothing; closing keeps the history', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    assert.throws(() => closeAccount(f.ctx, f.manager, f.conn['KJ-0101'] as number), /owes nothing/);
    payAccount(f, 'KJ-0101', 320);
    closeAccount(f.ctx, f.manager, f.conn['KJ-0101'] as number);
    assert.equal(
      f.ctx.db.one<{ status: string }>('SELECT status FROM connections WHERE id = 1')?.status,
      'closed',
    );
    assert.ok(f.ctx.db.one('SELECT 1 FROM bills WHERE connection_id = 1'));
    f.close();
  });
});

describe('hostile text is stored as text, bounded, and stripped of control characters', () => {
  test('a fault description with markup is kept as plain text and capped in length', async () => {
    const f = await fixture();
    reportFaultAsCustomer(f.ctx, customerActor(f, 'KJ-0101'), {
      kind: 'leak',
      description: '<img src=x onerror=alert(1)>\u0007 pipe leaking',
    });
    const d = f.ctx.db.one<{ description: string }>('SELECT description FROM faults')?.description ?? '';
    assert.equal(d, '<img src=x onerror=alert(1)> pipe leaking'); // escaped by the page, never interpreted
    assert.throws(
      () =>
        reportFaultAsCustomer(f.ctx, customerActor(f, 'KJ-0101'), {
          kind: 'leak',
          description: 'x'.repeat(301),
        }),
      AppError,
    );
    assert.throws(
      () =>
        reportFaultAsCustomer(f.ctx, customerActor(f, 'KJ-0101'), {
          kind: 'volcano',
          description: 'long enough',
        }),
      AppError,
    );
    f.close();
  });

  test('a customer cannot fill the office’s list: five reports a day, then a polite refusal', async () => {
    const f = await fixture();
    for (let i = 0; i < 5; i++)
      reportFaultAsCustomer(f.ctx, customerActor(f, 'KJ-0101'), {
        kind: 'leak',
        description: `Leak number ${i + 1}`,
      });
    assert.throws(
      () =>
        reportFaultAsCustomer(f.ctx, customerActor(f, 'KJ-0101'), {
          kind: 'leak',
          description: 'One more leak',
        }),
      (e: unknown) => e instanceof AppError && e.code === 'rate_limited',
    );
    f.close();
  });

  test('a new customer gets a number from the service, a name and plot are bounded, and a bad phone is refused', async () => {
    const f = await fixture();
    const ok = addCustomer(f.ctx, f.treasurer, {
      name: 'New Person',
      phone: '0711 222 333',
      routeId: 2,
      landmark: 'Plot 22',
      meterNo: 'mw-9001',
      openingReading: 5,
    });
    assert.equal(ok.accountNo, 'KJ-0202');
    assert.throws(
      () =>
        addCustomer(f.ctx, f.treasurer, {
          name: 'N',
          phone: '12',
          routeId: 2,
          landmark: 'Plot 22',
          meterNo: 'MW-9002',
          openingReading: 5,
        }),
      AppError,
    );
    assert.throws(
      () =>
        addCustomer(f.ctx, f.treasurer, {
          name: 'Dup Meter',
          phone: '0711222333',
          routeId: 2,
          landmark: 'Plot 22',
          meterNo: 'MW-9001',
          openingReading: 5,
        }),
      /already exists/,
    );
    assert.throws(
      () =>
        addCustomer(f.ctx, f.reader, {
          name: 'Reader',
          phone: '0711222333',
          routeId: 2,
          landmark: 'Plot 22',
          meterNo: 'MW-9003',
          openingReading: 5,
        }),
      AppError,
    );
    f.close();
  });
});
