import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import {
  correctReading,
  effectiveReading,
  recordProduction,
  recordReading,
  replaceMeter,
  roundView,
  submitRound,
} from '../src/server/services/readings.ts';
import { billMonth, billOf, fixture, readMonth, reviewAll } from './helpers.ts';
import { runBills } from '../src/server/services/billing.ts';

const rejects = (fn: () => unknown, code: string, re?: RegExp) =>
  assert.throws(
    fn,
    (e: unknown) => e instanceof AppError && e.code === code && (re ? re.test(e.message) : true),
  );

describe('recording a reading', () => {
  test('stores the use as the difference to the previous reading', async () => {
    const f = await fixture();
    const r = recordReading(f.ctx, f.reader, { meterId: f.meter['KJ-0101'] as number, value: 112 });
    assert.equal(r.use, 12);
    assert.equal(r.replay, false);
    assert.equal(effectiveReading(f.ctx, f.meter['KJ-0101'] as number, '2026-11')?.value, 112);
    f.close();
  });

  test('refuses a reading lower than the last one, and says what to do', async () => {
    const f = await fixture();
    rejects(
      () => recordReading(f.ctx, f.reader, { meterId: f.meter['KJ-0101'] as number, value: 99 }),
      'validation',
      /lower than the last reading \(100\).*Meter replaced/,
    );
    assert.equal(effectiveReading(f.ctx, f.meter['KJ-0101'] as number, '2026-11'), undefined);
    f.close();
  });

  test('refuses text, fractions, negatives and absurd jumps', async () => {
    const f = await fixture();
    const m = f.meter['KJ-0101'] as number;
    for (const v of ['112', 11.5, -4, null, 100 + 10_001]) {
      assert.throws(() => recordReading(f.ctx, f.reader, { meterId: m, value: v }), AppError);
    }
    f.close();
  });

  test('keying the same value again changes nothing (a double tap, a reload)', async () => {
    const f = await fixture();
    const m = f.meter['KJ-0101'] as number;
    const a = recordReading(f.ctx, f.reader, { meterId: m, value: 110 });
    const b = recordReading(f.ctx, f.reader, { meterId: m, value: 110 });
    assert.equal(b.replay, true);
    assert.equal(b.readingId, a.readingId);
    assert.equal(
      f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM readings WHERE meter_id = ?', m)?.n,
      2,
    ); // opening + one
    f.close();
  });

  test('a different value before the round is submitted replaces the entry and keeps the old one in the history', async () => {
    const f = await fixture();
    const m = f.meter['KJ-0101'] as number;
    const a = recordReading(f.ctx, f.reader, { meterId: m, value: 110 });
    const b = recordReading(f.ctx, f.reader, { meterId: m, value: 115 });
    assert.equal(b.replaced, true);
    assert.equal(effectiveReading(f.ctx, m, '2026-11')?.id, b.readingId);
    const old = f.ctx.db.one<{ supersedes_id: number }>(
      'SELECT supersedes_id FROM readings WHERE id = ?',
      b.readingId,
    );
    assert.equal(old?.supersedes_id, a.readingId);
    f.close();
  });

  test('flags a very high use and a zero use for a normal customer, never refuses them', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 10, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 });
    f.clock.advance(1);
    // next month: close and open
    const { closeMonth } = await import('./helpers.ts');
    closeMonth(f);
    const high = recordReading(f.ctx, f.reader, {
      meterId: f.meter['KJ-0101'] as number,
      value: (f.cum['KJ-0101'] as number) + 45,
    });
    assert.deepEqual(high.flags, ['high_use']);
    const zero = recordReading(f.ctx, f.reader, {
      meterId: f.meter['KJ-0102'] as number,
      value: f.cum['KJ-0102'] as number,
    });
    assert.deepEqual(zero.flags, ['zero_use']);
    f.close();
  });
});

describe('the database refuses what the application should already have refused', () => {
  test('a second effective reading for a meter and month', async () => {
    const f = await fixture();
    const m = f.meter['KJ-0101'] as number;
    recordReading(f.ctx, f.reader, { meterId: m, value: 110 });
    assert.throws(
      () =>
        f.ctx.db.run(
          `INSERT INTO readings (meter_id, period, kind, value, use_m3, flags, entered_by, entered_at) VALUES (?, '2026-11', 'actual', 120, 20, '[]', 1, 0)`,
          m,
        ),
      /duplicate_reading/,
    );
    f.close();
  });

  test('a reading lower than the previous one', async () => {
    const f = await fixture();
    const m = f.meter['KJ-0101'] as number;
    assert.throws(
      () =>
        f.ctx.db.run(
          `INSERT INTO readings (meter_id, period, kind, value, use_m3, flags, entered_by, entered_at) VALUES (?, '2026-11', 'actual', 50, 0, '[]', 1, 0)`,
          m,
        ),
      /backwards/,
    );
    f.close();
  });

  test('a reading in a month that is not open', async () => {
    const f = await fixture();
    assert.throws(
      () =>
        f.ctx.db.run(
          `INSERT INTO readings (meter_id, period, kind, value, use_m3, flags, entered_by, entered_at) VALUES (?, '2026-10', 'actual', 150, 50, '[]', 1, 0)`,
          f.meter['KJ-0101'] as number,
        ),
      /period_closed/,
    );
    f.close();
  });
});

describe('submitting a round', () => {
  test('is refused while a meter has no reading, and says how many', async () => {
    const f = await fixture();
    recordReading(f.ctx, f.reader, { meterId: f.meter['KJ-0101'] as number, value: 110 });
    rejects(() => submitRound(f.ctx, f.reader, 1), 'conflict', /2 meters have no reading/);
    f.close();
  });

  test('handing in twice is the same as once', async () => {
    const f = await fixture();
    readMonth(f, { 'KJ-0101': 5, 'KJ-0102': 5, 'KJ-0103': 5, 'KJ-0201': 5 }, { submit: false });
    const a = submitRound(f.ctx, f.reader, 1);
    const b = submitRound(f.ctx, f.reader, 1);
    assert.equal(a.replay, false);
    assert.equal(b.replay, true);
    assert.equal(b.submittedAt, a.submittedAt);
    f.close();
  });

  test('after the round is submitted the reader cannot change a reading, the treasurer can, with a reason', async () => {
    const f = await fixture();
    readMonth(f, { 'KJ-0101': 5, 'KJ-0102': 5, 'KJ-0103': 5, 'KJ-0201': 5 });
    const m = f.meter['KJ-0101'] as number;
    rejects(
      () => recordReading(f.ctx, f.reader, { meterId: m, value: 111 }),
      'conflict',
      /already submitted/,
    );
    rejects(() => correctReading(f.ctx, f.treasurer, { meterId: m, value: 111, reason: '' }), 'validation');
    const c = correctReading(f.ctx, f.treasurer, {
      meterId: m,
      value: 111,
      reason: 'Reader misread the last digit',
    });
    assert.equal(c.replaced, true);
    assert.equal(effectiveReading(f.ctx, m, '2026-11')?.value, 111);
    rejects(
      () => correctReading(f.ctx, f.treasurer, { meterId: m, value: 111, reason: 'Same again please' }),
      'conflict',
      /already recorded/,
    );
    f.close();
  });

  test('readings are frozen once the bills are made; a correction is an adjustment instead', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5, 'KJ-0102': 5, 'KJ-0103': 5, 'KJ-0201': 5 });
    rejects(
      () =>
        correctReading(f.ctx, f.treasurer, {
          meterId: f.meter['KJ-0101'] as number,
          value: 120,
          reason: 'Late correction',
        }),
      'conflict',
      /bills for this month are already made/,
    );
    f.close();
  });
});

describe('a meter replaced mid-month', () => {
  test('the month uses the old meter up to its final reading plus the new meter from its opening reading', async () => {
    const f = await fixture();
    const old = f.meter['KJ-0101'] as number; // reads 100
    const r = replaceMeter(f.ctx, f.reader, {
      meterId: old,
      finalReading: 108,
      newMeterNo: 'mw-0101b',
      openingReading: 3,
      reason: 'Old meter stopped turning',
    });
    assert.equal(r.use, 8);
    // the round now shows the new meter, still to be read
    const round = roundView(f.ctx, f.reader, 1);
    const line = round.meters.find((m) => m.accountNo === 'KJ-0101');
    assert.equal(line?.meterId, r.newMeterId);
    assert.equal(line?.meterNo, 'MW-0101B');
    assert.equal(line?.openingValue, 3);
    assert.equal(line?.state, 'todo');
    recordReading(f.ctx, f.reader, { meterId: r.newMeterId, value: 7 }); // 4 m3 on the new meter
    for (const a of ['KJ-0102', 'KJ-0103'])
      recordReading(f.ctx, f.reader, { meterId: f.meter[a] as number, value: (f.cum[a] as number) + 1 });
    submitRound(f.ctx, f.reader, 1);
    recordReading(f.ctx, f.reader, { meterId: f.meter['KJ-0201'] as number, value: 401 });
    submitRound(f.ctx, f.reader, 2);
    reviewAll(f);
    runBills(f.ctx, f.treasurer);
    const bill = billOf(f, 'KJ-0101', '2026-11');
    assert.equal(bill?.use_m3, 12); // 8 + 4
    assert.equal(bill?.total, 120 + 6 * 40 + 6 * 80);
    f.close();
  });

  test('the final reading cannot be lower than the previous reading, and the new number cannot be reused', async () => {
    const f = await fixture();
    const old = f.meter['KJ-0101'] as number;
    rejects(
      () =>
        replaceMeter(f.ctx, f.reader, {
          meterId: old,
          finalReading: 90,
          newMeterNo: 'MW-9',
          openingReading: 0,
          reason: 'Stopped turning',
        }),
      'validation',
      /lower than the last reading/,
    );
    rejects(
      () =>
        replaceMeter(f.ctx, f.reader, {
          meterId: old,
          finalReading: 105,
          newMeterNo: 'MW-0002',
          openingReading: 0,
          reason: 'Stopped turning',
        }),
      'conflict',
      /already exists/,
    );
    f.close();
  });

  test('the replacement is audited and appears in the treasurer’s review list', async () => {
    const f = await fixture();
    replaceMeter(f.ctx, f.reader, {
      meterId: f.meter['KJ-0101'] as number,
      finalReading: 105,
      newMeterNo: 'MW-NEW',
      openingReading: 0,
      reason: 'Stopped turning',
    });
    const audits = f.ctx.db.all<{ action: string }>(
      `SELECT action FROM audit_log WHERE action = 'meter.replaced'`,
    );
    assert.equal(audits.length, 1);
    const { reviewQueue } = await import('../src/server/services/readings.ts');
    assert.ok(
      reviewQueue(f.ctx, f.treasurer).items.some((i) => i.kind === 'final' && i.accountNo === 'KJ-0101'),
    );
    f.close();
  });

  test('a meter that was replaced cannot be read again, and cannot be estimated', async () => {
    const f = await fixture();
    const old = f.meter['KJ-0101'] as number;
    const r = replaceMeter(f.ctx, f.reader, {
      meterId: old,
      finalReading: 105,
      newMeterNo: 'MW-NEW',
      openingReading: 0,
      reason: 'Stopped turning',
    });
    rejects(
      () => recordReading(f.ctx, f.reader, { meterId: old, value: 106 }),
      'conflict',
      /This meter was replaced this month/,
    );
    const { recordEstimate } = await import('../src/server/services/readings.ts');
    rejects(
      () => recordEstimate(f.ctx, f.reader, { meterId: r.newMeterId, reason: 'no_access' }),
      'conflict',
      /replaced this month/,
    );
    f.close();
  });
});

describe('the source meter', () => {
  test('records water produced as the difference to the previous reading; the reader cannot change it, the treasurer can with a reason', async () => {
    const f = await fixture();
    f.ctx.db.run(
      `INSERT INTO production_readings (period, kind, value, entered_by, entered_at) VALUES ('2026-11', 'opening', 1000, ?, 0)`,
      (f.manager as { id: number }).id,
    );
    const a = recordProduction(f.ctx, f.reader, { value: 1500 });
    assert.equal(a.producedM3, 500);
    rejects(() => recordProduction(f.ctx, f.reader, { value: 1600 }), 'conflict', /already has a reading/);
    rejects(() => recordProduction(f.ctx, f.treasurer, { value: 1600 }), 'validation', /reason/);
    const b = recordProduction(f.ctx, f.treasurer, { value: 1600, reason: 'Reader misread the dial' });
    assert.equal(b.producedM3, 600);
    rejects(
      () => recordProduction(f.ctx, f.treasurer, { value: 900, reason: 'Trying to go down' }),
      'validation',
      /lower/,
    );
    f.close();
  });
});
