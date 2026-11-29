import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import { computeCharge } from '../src/domain/tariff.ts';
import { AppError } from '../src/shared/errors.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import { getBill, runBills } from '../src/server/services/billing.ts';
import { setTariff } from '../src/server/services/setup.ts';
import { recordReading, submitRound } from '../src/server/services/readings.ts';
import { balanceOf } from '../src/server/queries.ts';
import {
  billMonth,
  billOf,
  closeMonth,
  fixture,
  payAccount,
  readMonth,
  reviewAll,
  SAMPLE_TARIFF,
} from './helpers.ts';

const rejects = (fn: () => unknown, code: string, re?: RegExp) =>
  assert.throws(
    fn,
    (e: unknown) => e instanceof AppError && e.code === code && (re ? re.test(e.message) : true),
  );

const ACCOUNTS = ['KJ-0101', 'KJ-0102', 'KJ-0103', 'KJ-0201'];

describe('the bill run: what must be true before it starts', () => {
  test('refused while a route is not submitted', async () => {
    const f = await fixture();
    readMonth(f, { 'KJ-0101': 5 }, { submit: false });
    submitRound(f.ctx, f.reader, 1);
    rejects(() => runBills(f.ctx, f.treasurer), 'conflict', /Route 2 not submitted/);
    f.close();
  });

  test('refused while a flagged reading has no decision, and allowed once it has one', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 });
    closeMonth(f);
    readMonth(f, { 'KJ-0101': 60, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 }); // 60 is a high use
    rejects(() => runBills(f.ctx, f.treasurer), 'conflict', /1 reading needs a decision/);
    reviewAll(f);
    assert.equal(runBills(f.ctx, f.treasurer).bills, 4);
    f.close();
  });

  test('cannot run twice for a month', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    rejects(() => runBills(f.ctx, f.treasurer), 'conflict', /already made/);
    f.close();
  });

  test('the reader cannot run it', async () => {
    const f = await fixture();
    readMonth(f, { 'KJ-0101': 5 });
    rejects(() => runBills(f.ctx, f.reader), 'forbidden');
    f.close();
  });
});

describe('a bill', () => {
  test('is the standing charge plus tiered use, line by line, and the lines add up to the total', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 25, 'KJ-0102': 0, 'KJ-0103': 6, 'KJ-0201': 7 });
    const b = getBill(f.ctx, f.treasurer, billOf(f, 'KJ-0101', '2026-11')?.id as number);
    assert.equal(b.total, 2_130);
    assert.deepEqual(
      b.lines.map((l) => [l.kind, l.m3, l.rate, l.amount]),
      [
        ['standing', 0, 120, 120],
        ['band', 6, 40, 240],
        ['band', 14, 80, 1_120],
        ['band', 5, 130, 650],
      ],
    );
    assert.equal(
      b.lines.reduce((n, l) => n + l.amount, 0),
      b.total,
    );
    assert.equal(billOf(f, 'KJ-0102', '2026-11')?.total, 120); // no use: the standing charge only
    assert.equal(billOf(f, 'KJ-0103', '2026-11')?.total, 360);
    assert.equal(billOf(f, 'KJ-0201', '2026-11')?.total, 440);
    f.close();
  });

  test('carries the balance brought forward as a snapshot, not as a second charge', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 }); // 120 + 240 + 320 = 680... use 10 = 6 at 40, 4 at 80
    const first = billOf(f, 'KJ-0101', '2026-11')?.total as number;
    assert.equal(first, 120 + 6 * 40 + 4 * 80);
    closeMonth(f);
    billMonth(f, { 'KJ-0101': 10 });
    const second = billOf(f, 'KJ-0101', '2026-12');
    assert.equal(second?.previous_balance, first);
    const view = getBill(f.ctx, f.treasurer, second?.id as number);
    assert.equal(view.amountDue, first + (second?.total as number));
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, first + (second?.total as number));
    f.close();
  });

  test('is written with the tariff of its month, and a later tariff change does not touch it', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 });
    const before = billOf(f, 'KJ-0101', '2026-11')?.total;
    const set = setTariff(f.ctx, f.manager, { ...SAMPLE_TARIFF, name: 'Dearer', standing: 200 });
    assert.equal(set.effectivePeriod, '2026-12'); // this month is already billed
    assert.equal(billOf(f, 'KJ-0101', '2026-11')?.total, before);
    closeMonth(f);
    billMonth(f, { 'KJ-0101': 10 });
    assert.equal(billOf(f, 'KJ-0101', '2026-12')?.total, 200 + 6 * 40 + 4 * 80);
    f.close();
  });

  test('a tariff with a gap, an overlap or a fractional rate is refused with the band to blame', async () => {
    const f = await fixture();
    rejects(
      () =>
        setTariff(f.ctx, f.manager, {
          ...SAMPLE_TARIFF,
          bands: [
            { upTo: 20, rate: 40 },
            { upTo: 6, rate: 80 },
            { upTo: null, rate: 130 },
          ],
        }),
      'validation',
      /Band 2/,
    );
    rejects(
      () => setTariff(f.ctx, f.manager, { ...SAMPLE_TARIFF, bands: [{ upTo: null, rate: 2.5 }] }),
      'validation',
      /whole number/,
    );
    rejects(() => setTariff(f.ctx, f.treasurer, SAMPLE_TARIFF), 'forbidden');
    f.close();
  });

  test('a disconnected account is not billed', async () => {
    const f = await fixture();
    f.ctx.db.run(
      `INSERT INTO disconnections (connection_id, decision, overdue_amount, note, decided_by, decided_at) VALUES (?, 'approved', 600, 'test', 1, 0)`,
      f.conn['KJ-0103'] as number,
    );
    for (const a of ['KJ-0101', 'KJ-0102', 'KJ-0201']) {
      f.cum[a] = (f.cum[a] as number) + 5;
      recordReading(f.ctx, f.reader, { meterId: f.meter[a] as number, value: f.cum[a] as number });
    }
    for (const r of [1, 2]) submitRound(f.ctx, f.reader, r);
    const run = runBills(f.ctx, f.treasurer);
    assert.equal(run.bills, 3);
    assert.equal(run.skippedDisconnected, 1);
    assert.equal(billOf(f, 'KJ-0103', '2026-11'), undefined);
    f.close();
  });

  test('the journal records every bill and the books agree', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 25, 'KJ-0102': 3, 'KJ-0103': 6, 'KJ-0201': 0 });
    const r = verifyLedger(f.ctx);
    assert.ok(ledgerIsSound(r), JSON.stringify(r));
    assert.equal(r.accounts.find((a) => a.code === '4000')?.balance, 2_130 + 240 + 360 + 120);
    f.close();
  });

  test('property: every bill equals the tariff function for the use billed, and its lines add up', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 300 }), { minLength: 4, maxLength: 4 }),
        async (uses) => {
          const f = await fixture();
          billMonth(f, Object.fromEntries(ACCOUNTS.map((a, i) => [a, uses[i] as number])));
          const tariff = { standing: SAMPLE_TARIFF.standing, bands: SAMPLE_TARIFF.bands };
          ACCOUNTS.forEach((a, i) => {
            const b = billOf(f, a, '2026-11');
            assert.equal(b?.total, computeCharge(tariff, uses[i] as number).total);
            const sum = f.ctx.db.one<{ n: number }>(
              'SELECT SUM(amount) AS n FROM bill_lines WHERE bill_id = ?',
              b?.id as number,
            )?.n;
            assert.equal(sum, b?.total);
          });
          assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
          f.close();
        },
      ),
      { numRuns: 20 },
    );
  });

  test('refuses an absurd bill at the database: lines above the total cannot be written', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    const id = billOf(f, 'KJ-0101', '2026-11')?.id as number;
    assert.throws(
      () =>
        f.ctx.db.run(
          `INSERT INTO bill_lines (bill_id, kind, seq, m3, rate, amount) VALUES (?, 'band', 9, 1, 1, 999999)`,
          id,
        ),
      /bill lines cannot add up/,
    );
    f.close();
  });

  test('payments reduce the balance and the amount still due on the bill is derived oldest first', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10 });
    const total = billOf(f, 'KJ-0101', '2026-11')?.total as number;
    payAccount(f, 'KJ-0101', 300);
    const view = getBill(f.ctx, f.treasurer, billOf(f, 'KJ-0101', '2026-11')?.id as number);
    assert.equal(view.remaining, total - 300);
    f.close();
  });
});
