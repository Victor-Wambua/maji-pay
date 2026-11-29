import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { balanceOf } from '../src/server/queries.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import {
  decideAdjustment,
  listAdjustments,
  listDisputes,
  openDispute,
  requestAdjustment,
  resolveDispute,
} from '../src/server/services/adjustments.ts';
import { openDisputeAsCustomer } from '../src/server/services/customer.ts';
import { billMonth, billOf, customerActor, fixture } from './helpers.ts';

const rejects = (fn: () => unknown, code: string, re?: RegExp) =>
  assert.throws(
    fn,
    (e: unknown) => e instanceof AppError && e.code === code && (re ? re.test(e.message) : true),
  );

const credit = (f: Awaited<ReturnType<typeof fixture>>, over: Record<string, unknown> = {}) =>
  requestAdjustment(f.ctx, f.treasurer, {
    connectionId: f.conn['KJ-0101'],
    direction: 'credit',
    kind: 'correction',
    amount: 100,
    reason: 'Water office error on the bill',
    ...over,
  });

describe('adjustments need a second person', () => {
  test('a request changes nothing until it is approved, then reduces the balance and posts to the journal', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 });
    const before = balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance;
    const { id } = credit(f);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, before);
    decideAdjustment(f.ctx, f.manager, id, 'approve', 'Checked against the bill');
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, before - 100);
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    f.close();
  });

  test('the person who asked cannot decide it, in the service or in the database', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 });
    const mine = requestAdjustment(f.ctx, f.manager, {
      connectionId: f.conn['KJ-0101'],
      direction: 'credit',
      kind: 'correction',
      amount: 50,
      reason: 'Manager asked for this',
    });
    rejects(
      () => decideAdjustment(f.ctx, f.manager, mine.id, 'approve', 'Approving my own'),
      'forbidden',
      /someone else/,
    );
    assert.throws(
      () =>
        f.ctx.db.run(
          `UPDATE adjustments SET status = 'approved', decided_by = requested_by, decided_at = 1, period = '2026-11' WHERE id = ?`,
          mine.id,
        ),
      /CHECK constraint/,
    );
    f.close();
  });

  test('a treasurer, reader and viewer cannot decide', async () => {
    const f = await fixture();
    const { id } = credit(f);
    for (const who of [f.treasurer, f.reader, f.viewer])
      rejects(() => decideAdjustment(f.ctx, who, id, 'approve', 'no'), 'forbidden');
    f.close();
  });

  test('a decided request cannot be decided again or edited', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 });
    const { id } = credit(f);
    decideAdjustment(f.ctx, f.manager, id, 'reject', 'Not justified');
    rejects(
      () => decideAdjustment(f.ctx, f.manager, id, 'approve', 'Changed my mind'),
      'conflict',
      /already decided/,
    );
    assert.throws(() => f.ctx.db.run('UPDATE adjustments SET amount = 5 WHERE id = ?', id), /decided once/);
    assert.throws(() => f.ctx.db.run('DELETE FROM adjustments WHERE id = ?', id), /cannot be deleted/);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 120 + 6 * 40 + 4 * 80); // a rejected request changed nothing
    f.close();
  });

  test('limits: a credit cannot exceed the bill it names, a waiver cannot exceed what is owed, only a correction adds a charge', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 }); // 320
    const billId = billOf(f, 'KJ-0101', '2026-11')?.id;
    rejects(() => credit(f, { billId, amount: 321 }), 'validation', /more than the bill/);
    rejects(() => credit(f, { kind: 'waiver', amount: 321 }), 'validation', /more than the account owes/);
    rejects(() => credit(f, { direction: 'charge', kind: 'waiver' }), 'validation', /Only a correction/);
    rejects(() => credit(f, { amount: 10.5 }), 'validation');
    rejects(() => credit(f, { reason: 'no' }), 'validation');
    rejects(
      () =>
        requestAdjustment(f.ctx, f.reader, {
          connectionId: 1,
          direction: 'credit',
          kind: 'correction',
          amount: 1,
          reason: 'Reader tries',
        }),
      'forbidden',
    );
    f.close();
  });

  test('a charge correction adds to the balance and to sales', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    const { id } = credit(f, {
      direction: 'charge',
      amount: 80,
      reason: 'Under-billed after a reading error',
    });
    decideAdjustment(f.ctx, f.manager, id, 'approve', 'Confirmed with the reader');
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 320 + 80);
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    assert.equal(listAdjustments(f.ctx, f.manager, 'approved').length, 1);
    f.close();
  });
});

describe('a dispute never edits a bill', () => {
  test('a customer opens one, the treasurer resolves it with a credit request, the manager approves it', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 });
    const bill = billOf(f, 'KJ-0101', '2026-11');
    const d = openDisputeAsCustomer(f.ctx, customerActor(f, 'KJ-0101'), {
      billId: bill?.id,
      note: 'The meter was read on the wrong day',
    });
    assert.equal(listDisputes(f.ctx, f.treasurer).length, 1);
    const r = resolveDispute(f.ctx, f.treasurer, d.id, {
      outcome: 'credit',
      amount: 120,
      note: 'Reading date error confirmed',
    });
    assert.ok(r.adjustmentId);
    assert.equal(billOf(f, 'KJ-0101', '2026-11')?.total, bill?.total); // the bill is untouched
    decideAdjustment(f.ctx, f.manager, r.adjustmentId as number, 'approve', 'Agreed');
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, (bill?.total as number) - 120);
    rejects(
      () => resolveDispute(f.ctx, f.treasurer, d.id, { outcome: 'no_change', note: 'Again please' }),
      'conflict',
      /already answered/,
    );
    f.close();
  });

  test('"no change" closes it with the reason and creates no adjustment', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 });
    const d = openDispute(f.ctx, f.treasurer, {
      billId: billOf(f, 'KJ-0101', '2026-11')?.id,
      note: 'Customer asked about use',
    });
    const r = resolveDispute(f.ctx, f.treasurer, d.id, {
      outcome: 'no_change',
      note: 'Meter checked, reading correct',
    });
    assert.equal(r.adjustmentId, null);
    f.close();
  });

  test('a customer can only dispute their own bill, and only once at a time', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 10 });
    const mine = billOf(f, 'KJ-0101', '2026-11')?.id;
    rejects(
      () =>
        openDisputeAsCustomer(f.ctx, customerActor(f, 'KJ-0102'), {
          billId: mine,
          note: 'Not my bill really',
        }),
      'not_found',
    );
    openDisputeAsCustomer(f.ctx, customerActor(f, 'KJ-0101'), { billId: mine, note: 'Use looks too high' });
    rejects(
      () =>
        openDisputeAsCustomer(f.ctx, customerActor(f, 'KJ-0101'), {
          billId: mine,
          note: 'Asking a second time',
        }),
      'conflict',
      /already has a question/,
    );
    f.close();
  });
});
