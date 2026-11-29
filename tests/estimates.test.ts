import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { runBills } from '../src/server/services/billing.ts';
import { recordEstimate, recordReading, reviewQueue, submitRound } from '../src/server/services/readings.ts';
import { billMonth, billOf, closeMonth, fixture, readMonth, reviewAll } from './helpers.ts';

const rejects = (fn: () => unknown, code: string, re?: RegExp) =>
  assert.throws(
    fn,
    (e: unknown) => e instanceof AppError && e.code === code && (re ? re.test(e.message) : true),
  );

const U = { 'KJ-0101': 10, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 };

describe('estimating a meter that could not be read', () => {
  test('needs a reason from the list and some history to average', async () => {
    const f = await fixture();
    const m = f.meter['KJ-0101'] as number;
    rejects(
      () => recordEstimate(f.ctx, f.reader, { meterId: m, reason: 'because' }),
      'validation',
      /Choose why/,
    );
    rejects(
      () => recordEstimate(f.ctx, f.reader, { meterId: m, reason: 'no_access' }),
      'conflict',
      /no earlier use/,
    );
    f.close();
  });

  test('a reader cannot state an estimate by hand; a treasurer can', async () => {
    const f = await fixture();
    const m = f.meter['KJ-0101'] as number;
    rejects(
      () => recordEstimate(f.ctx, f.reader, { meterId: m, reason: 'no_access', useM3: 9 }),
      'forbidden',
    );
    const r = recordEstimate(f.ctx, f.treasurer, { meterId: m, reason: 'meter_missing', useM3: 9 });
    assert.equal(r.use, 9);
    f.close();
  });

  test('the estimate is the average of recent real uses and the bill says estimated', async () => {
    const f = await fixture();
    billMonth(f, { ...U, 'KJ-0101': 8 });
    closeMonth(f);
    // next month: the meter of KJ-0101 cannot be read
    const e = recordEstimate(f.ctx, f.reader, {
      meterId: f.meter['KJ-0101'] as number,
      reason: 'no_access',
      note: 'Gate locked',
    });
    assert.equal(e.use, 8);
    for (const a of ['KJ-0102', 'KJ-0103', 'KJ-0201']) {
      f.cum[a] = (f.cum[a] as number) + 10;
      recordReading(f.ctx, f.reader, { meterId: f.meter[a] as number, value: f.cum[a] as number });
    }
    for (const r of [1, 2]) submitRound(f.ctx, f.reader, r);
    const q = reviewQueue(f.ctx, f.treasurer);
    assert.ok(
      q.items.some(
        (i) => i.kind === 'estimate' && i.accountNo === 'KJ-0101' && i.reason?.includes('Gate locked'),
      ),
    );
    reviewAll(f);
    runBills(f.ctx, f.treasurer);
    const bill = billOf(f, 'KJ-0101', '2026-12');
    assert.equal(bill?.estimated, 1);
    assert.equal(bill?.use_m3, 8);
    f.close();
  });

  test('two estimates in a row are flagged', async () => {
    const f = await fixture();
    billMonth(f, U);
    closeMonth(f);
    recordEstimate(f.ctx, f.reader, { meterId: f.meter['KJ-0101'] as number, reason: 'no_access' });
    for (const a of ['KJ-0102', 'KJ-0103', 'KJ-0201']) {
      f.cum[a] = (f.cum[a] as number) + 10;
      recordReading(f.ctx, f.reader, { meterId: f.meter[a] as number, value: f.cum[a] as number });
    }
    for (const r of [1, 2]) submitRound(f.ctx, f.reader, r);
    reviewAll(f);
    runBills(f.ctx, f.treasurer);
    closeMonth(f);
    const second = recordEstimate(f.ctx, f.reader, {
      meterId: f.meter['KJ-0101'] as number,
      reason: 'no_access',
    });
    assert.deepEqual(second.flags, ['consecutive_estimates']);
    f.close();
  });
});

describe('true-up at the next real reading', () => {
  test('two estimated months of 10 followed by a meter that moved 26 bills 6 more, and no water is billed twice', async () => {
    const f = await fixture();
    billMonth(f, U); // month 1: real, 10 each
    closeMonth(f);
    const account = 'KJ-0101';
    for (const month of ['2026-12', '2027-01']) {
      recordEstimate(f.ctx, f.reader, { meterId: f.meter[account] as number, reason: 'meter_buried' });
      for (const a of ['KJ-0102', 'KJ-0103', 'KJ-0201']) {
        f.cum[a] = (f.cum[a] as number) + 10;
        recordReading(f.ctx, f.reader, { meterId: f.meter[a] as number, value: f.cum[a] as number });
      }
      for (const r of [1, 2]) submitRound(f.ctx, f.reader, r);
      reviewAll(f);
      runBills(f.ctx, f.treasurer);
      assert.equal(billOf(f, account, month)?.use_m3, 10);
      closeMonth(f);
    }
    // month 4: the meter is dug out and has moved 26 since the last real reading
    f.cum[account] = (f.cum[account] as number) + 26;
    recordReading(f.ctx, f.reader, { meterId: f.meter[account] as number, value: f.cum[account] as number });
    for (const a of ['KJ-0102', 'KJ-0103', 'KJ-0201']) {
      f.cum[a] = (f.cum[a] as number) + 10;
      recordReading(f.ctx, f.reader, { meterId: f.meter[a] as number, value: f.cum[a] as number });
    }
    for (const r of [1, 2]) submitRound(f.ctx, f.reader, r);
    reviewAll(f);
    runBills(f.ctx, f.treasurer);
    const real = billOf(f, account, '2027-02');
    assert.equal(real?.use_m3, 6); // 26 moved, 20 already billed on estimates
    assert.equal(real?.movement_m3, 26); // the meter itself moved 26
    const total = f.ctx.db.one<{ n: number }>(
      'SELECT SUM(use_m3) AS n FROM bills WHERE connection_id = ?',
      f.conn[account] as number,
    )?.n;
    assert.equal(total, 10 + 10 + 10 + 6); // = the movement from the first reading (10) plus the 26 since
    f.close();
  });

  test('an estimate that was too high leaves a credit in cubic metres that is used next month', async () => {
    const f = await fixture();
    billMonth(f, { ...U, 'KJ-0101': 20 });
    closeMonth(f);
    const account = 'KJ-0101';
    recordEstimate(f.ctx, f.reader, { meterId: f.meter[account] as number, reason: 'no_access' }); // estimate 20
    for (const a of ['KJ-0102', 'KJ-0103', 'KJ-0201']) {
      f.cum[a] = (f.cum[a] as number) + 10;
      recordReading(f.ctx, f.reader, { meterId: f.meter[a] as number, value: f.cum[a] as number });
    }
    for (const r of [1, 2]) submitRound(f.ctx, f.reader, r);
    reviewAll(f);
    runBills(f.ctx, f.treasurer);
    closeMonth(f);
    // the real use over that month was only 12
    f.cum[account] = (f.cum[account] as number) + 12;
    recordReading(f.ctx, f.reader, { meterId: f.meter[account] as number, value: f.cum[account] as number });
    for (const a of ['KJ-0102', 'KJ-0103', 'KJ-0201']) {
      f.cum[a] = (f.cum[a] as number) + 10;
      recordReading(f.ctx, f.reader, { meterId: f.meter[a] as number, value: f.cum[a] as number });
    }
    for (const r of [1, 2]) submitRound(f.ctx, f.reader, r);
    reviewAll(f);
    runBills(f.ctx, f.treasurer);
    const b = f.ctx.db.one<{ use_m3: number; trueup_credit_after: number }>(
      'SELECT use_m3, trueup_credit_after FROM bills WHERE connection_id = ? AND period = ?',
      f.conn[account] as number,
      '2027-01',
    );
    assert.equal(b?.use_m3, 0);
    assert.equal(b?.trueup_credit_after, 8);
    f.close();
  });
});
