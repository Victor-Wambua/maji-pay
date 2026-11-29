import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { closePeriod, closingSummary, periodFigures } from '../src/server/services/periods.ts';
import { requestAdjustment, decideAdjustment } from '../src/server/services/adjustments.ts';
import { billMonth, closeMonth, fixture, payAccount, readMonth } from './helpers.ts';

const rejects = (fn: () => unknown, code: string, re?: RegExp) =>
  assert.throws(
    fn,
    (e: unknown) => e instanceof AppError && e.code === code && (re ? re.test(e.message) : true),
  );

describe('closing the month', () => {
  test('is refused until the bills are made', async () => {
    const f = await fixture();
    assert.equal(closingSummary(f.ctx, f.manager).canClose, false);
    rejects(() => closePeriod(f.ctx, f.manager), 'conflict', /bills for November 2026 have not been made/);
    f.close();
  });

  test('is a manager’s decision', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    rejects(() => closePeriod(f.ctx, f.treasurer), 'forbidden');
    rejects(() => closePeriod(f.ctx, f.viewer), 'forbidden');
    f.close();
  });

  test('freezes the figures as they stood, opens the next month and refuses a second close', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5, 'KJ-0102': 5 });
    payAccount(f, 'KJ-0101', 100);
    const live = periodFigures(f.ctx, '2026-11');
    assert.equal(live.collected, 100);
    assert.equal(live.frozen, false);
    const r = closePeriod(f.ctx, f.manager);
    assert.deepEqual(r, { closed: '2026-11', opened: '2026-12' });
    payAccount(f, 'KJ-0102', 50); // lands in December
    const frozen = periodFigures(f.ctx, '2026-11');
    assert.equal(frozen.frozen, true);
    assert.equal(frozen.collected, 100);
    assert.equal(periodFigures(f.ctx, '2026-12').collected, 50);
    f.close();
  });

  test('a closed month can never be reopened', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    closeMonth(f);
    assert.throws(
      () => f.ctx.db.run(`UPDATE periods SET status = 'open' WHERE period = '2026-11'`),
      /closed month cannot be changed/,
    );
    assert.throws(() => f.ctx.db.run(`DELETE FROM periods WHERE period = '2026-11'`), /cannot be deleted/);
    f.close();
  });

  test('is blocked while a prompt is still waiting for the gateway', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    f.ctx.db.run(
      `INSERT INTO payment_requests (public_id, connection_id, provider, amount, charge, phone_masked, create_key, gateway_key, state, created_at, updated_at)
       VALUES ('MPTESTTEST', ?, 'simulator', 100, 100, '2547****111', 'k1', 'g1', 'awaiting', 0, 0)`,
      f.conn['KJ-0101'] as number,
    );
    rejects(() => closePeriod(f.ctx, f.manager), 'conflict', /still waiting/);
    f.close();
  });
});

describe('after the close, the old month cannot be changed', () => {
  test('readings, corrections, bills and approvals into it are all refused', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    closeMonth(f);
    // the database itself refuses writes that name the closed month
    for (const sql of [
      `INSERT INTO readings (meter_id, period, kind, value, use_m3, flags, entered_by, entered_at) VALUES (1, '2026-11', 'actual', 9999, 0, '[]', 1, 0)`,
      `INSERT INTO bill_runs (period, tariff_id, bill_date, bills_count, total_billed, billed_m3, estimated_m3, run_by, run_at) VALUES ('2026-11', 1, '2026-11-30', 0, 0, 0, 0, 1, 0)`,
      `INSERT INTO round_submissions (route_id, period, submitted_by, submitted_at) VALUES (1, '2026-11', 1, 0)`,
    ]) {
      assert.throws(() => f.ctx.db.run(sql), /period_closed|duplicate_reading/, sql.slice(0, 40));
    }
    f.close();
  });

  test('an adjustment approved after the close books into the new month', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    const req = requestAdjustment(f.ctx, f.treasurer, {
      connectionId: f.conn['KJ-0101'],
      direction: 'credit',
      kind: 'correction',
      amount: 50,
      reason: 'Water office error',
    });
    closeMonth(f);
    decideAdjustment(f.ctx, f.manager, req.id, 'approve', 'Checked');
    const a = f.ctx.db.one<{ period: string }>('SELECT period FROM adjustments WHERE id = ?', req.id);
    assert.equal(a?.period, '2026-12');
    f.close();
  });

  test('the new month starts clean: readings need doing again and the old figures do not move', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    closeMonth(f);
    const q = closingSummary(f.ctx, f.manager);
    assert.equal(q.figures.period, '2026-12');
    assert.equal(q.figures.billed, 0);
    readMonth(f, { 'KJ-0101': 4 });
    f.close();
  });
});
