import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { balanceOf, isDisconnected } from '../src/server/queries.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import { openDispute } from '../src/server/services/adjustments.ts';
import {
  approveDisconnection,
  approveReconnection,
  deferDisconnection,
  disconnectionView,
} from '../src/server/services/disconnections.ts';
import { billMonth, billOf, closeMonth, DAY, fixture, payAccount } from './helpers.ts';

const rejects = (fn: () => unknown, code: string, re?: RegExp) =>
  assert.throws(
    fn,
    (e: unknown) => e instanceof AppError && e.code === code && (re ? re.test(e.message) : true),
  );

/** Two months billed and nothing paid, then time moves on past the due date and the grace days. */
async function overdue() {
  const f = await fixture();
  billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 2, 'KJ-0103': 10, 'KJ-0201': 10 });
  closeMonth(f);
  billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 2, 'KJ-0103': 10, 'KJ-0201': 10 });
  f.clock.advance(40 * DAY);
  return f;
}

describe('who is on the disconnection list', () => {
  test('only accounts whose unpaid amount past the grace days reaches the threshold', async () => {
    const f = await overdue();
    const v = disconnectionView(f.ctx, f.treasurer);
    // KJ-0102 uses little: 2 bills of KES 200 are below the KES 500 threshold
    assert.deepEqual(v.candidates.map((c) => c.accountNo).sort(), ['KJ-0101', 'KJ-0103', 'KJ-0201']);
    assert.equal(v.rule.threshold, 500);
    assert.equal(v.rule.graceDays, 7);
    f.close();
  });

  test('a bill that is not yet past due plus the grace days does not count', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 });
    f.clock.advance(15 * DAY); // due in 14 days, grace 7: one day overdue only
    assert.equal(disconnectionView(f.ctx, f.treasurer).candidates.length, 0);
    f.clock.advance(7 * DAY);
    assert.equal(disconnectionView(f.ctx, f.treasurer).candidates.length, 4);
    f.close();
  });

  test('paying clears the account off the list', async () => {
    const f = await overdue();
    payAccount(f, 'KJ-0101', balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance);
    assert.ok(!disconnectionView(f.ctx, f.treasurer).candidates.some((c) => c.accountNo === 'KJ-0101'));
    f.close();
  });

  test('an open dispute leaves the account off the list', async () => {
    const f = await overdue();
    openDispute(f.ctx, f.treasurer, {
      billId: billOf(f, 'KJ-0101', '2026-11')?.id,
      note: 'Customer says the meter is wrong',
    });
    const v = disconnectionView(f.ctx, f.treasurer);
    assert.ok(!v.candidates.some((c) => c.accountNo === 'KJ-0101'));
    assert.equal(v.excludedForDispute, 1);
    f.close();
  });
});

describe('deciding', () => {
  test('nothing disconnects by itself, however old the debt', async () => {
    const f = await overdue();
    f.clock.advance(365 * DAY);
    assert.equal(isDisconnected(f.ctx, f.conn['KJ-0101'] as number), false);
    f.close();
  });

  test('only a manager can approve or defer', async () => {
    const f = await overdue();
    for (const who of [f.treasurer, f.reader, f.viewer]) {
      rejects(() => approveDisconnection(f.ctx, who, f.conn['KJ-0101'] as number, 'Approving'), 'forbidden');
      rejects(() => deferDisconnection(f.ctx, who, f.conn['KJ-0101'] as number, 14, 'Waiting'), 'forbidden');
    }
    f.close();
  });

  test('approval records the decision and adds the reconnection fee as a visible charge', async () => {
    const f = await overdue();
    const before = balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance;
    approveDisconnection(f.ctx, f.manager, f.conn['KJ-0101'] as number, 'Two bills unpaid, reminders given');
    assert.equal(isDisconnected(f.ctx, f.conn['KJ-0101'] as number), true);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, before + 500);
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    rejects(
      () => approveDisconnection(f.ctx, f.manager, f.conn['KJ-0101'] as number, 'Again'),
      'conflict',
      /not on the list/,
    );
    f.close();
  });

  test('deferring takes the account off the list until the date, then it comes back', async () => {
    const f = await overdue();
    const r = deferDisconnection(
      f.ctx,
      f.manager,
      f.conn['KJ-0101'] as number,
      14,
      'Family bereavement, paying next week',
    );
    assert.ok(
      disconnectionView(f.ctx, f.treasurer).deferred.some(
        (d) => d.accountNo === 'KJ-0101' && d.until === r.until,
      ),
    );
    assert.ok(!disconnectionView(f.ctx, f.treasurer).candidates.some((c) => c.accountNo === 'KJ-0101'));
    f.clock.advance(15 * DAY);
    assert.ok(disconnectionView(f.ctx, f.treasurer).candidates.some((c) => c.accountNo === 'KJ-0101'));
    f.close();
  });

  test('an account must be on the list to be approved', async () => {
    const f = await overdue();
    rejects(
      () => approveDisconnection(f.ctx, f.manager, f.conn['KJ-0102'] as number, 'Not on the list'),
      'conflict',
      /not on the list/,
    );
    f.close();
  });
});

describe('reconnection', () => {
  test('a later payment puts the customer in the queue; it is never automatic and needs the fee paid', async () => {
    const f = await overdue();
    const id = f.conn['KJ-0101'] as number;
    approveDisconnection(f.ctx, f.manager, id, 'Two bills unpaid');
    const owed = balanceOf(f.ctx, id).balance;
    assert.ok(
      disconnectionView(f.ctx, f.treasurer).waitingForPayment.some(
        (w) => w.accountNo === 'KJ-0101' && w.toPay === owed,
      ),
    );
    payAccount(f, 'KJ-0101', owed - 500); // the bills but not the fee
    assert.ok(disconnectionView(f.ctx, f.treasurer).waitingForPayment.some((w) => w.accountNo === 'KJ-0101'));
    rejects(
      () => approveReconnection(f.ctx, f.manager, id, 'Reconnecting'),
      'conflict',
      /still owes KES 500/,
    );
    payAccount(f, 'KJ-0101', 500);
    assert.ok(disconnectionView(f.ctx, f.treasurer).readyToReconnect.some((r) => r.accountNo === 'KJ-0101'));
    assert.equal(isDisconnected(f.ctx, id), true); // paid, still disconnected until a person decides
    rejects(() => approveReconnection(f.ctx, f.treasurer, id, 'Reconnecting'), 'forbidden');
    approveReconnection(f.ctx, f.manager, id, 'Paid in full, plumber to reconnect');
    assert.equal(isDisconnected(f.ctx, id), false);
    rejects(() => approveReconnection(f.ctx, f.manager, id, 'Again'), 'conflict', /not disconnected/);
    f.close();
  });

  test('decisions are append-only', async () => {
    const f = await overdue();
    approveDisconnection(f.ctx, f.manager, f.conn['KJ-0101'] as number, 'Two bills unpaid');
    assert.throws(() => f.ctx.db.run(`UPDATE disconnections SET note = 'edited'`), /append-only/);
    assert.throws(() => f.ctx.db.run('DELETE FROM disconnections'), /append-only/);
    f.close();
  });
});
