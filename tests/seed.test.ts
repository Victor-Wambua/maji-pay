import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { verifyAuditChain } from '../src/server/audit.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import { dashboard } from '../src/server/services/reports.ts';
import { disconnectionView } from '../src/server/services/disconnections.ts';
import { reviewQueue } from '../src/server/services/readings.ts';
import { seeded } from './helpers.ts';

describe('the demo seed', () => {
  test('builds a scheme whose books agree, with an intact audit trail', async () => {
    const f = await seeded();
    const report = verifyLedger(f.ctx);
    assert.ok(ledgerIsSound(report), JSON.stringify(report));
    assert.equal(verifyAuditChain(f.ctx), null);
    f.close();
  });

  test('has three closed months and the current one open', async () => {
    const f = await seeded();
    const rows = f.ctx.db.all<{ period: string; status: string }>(
      'SELECT period, status FROM periods ORDER BY period',
    );
    assert.deepEqual(
      rows.map((r) => r.status),
      ['closed', 'closed', 'closed', 'open'],
    );
    assert.equal(rows.at(-1)?.period, '2026-11');
    f.close();
  });

  test('leaves route 1 to be read and routes 2 and 3 submitted, with items for the treasurer to review', async () => {
    const f = await seeded();
    const q = reviewQueue(f.ctx, f.treasurer);
    assert.deepEqual(
      q.routes.map((r) => r.submitted),
      [false, true, true],
    );
    assert.ok(
      q.items.some((i) => i.flags.includes('high_use')),
      'a high-use reading',
    );
    assert.ok(
      q.items.some((i) => i.flags.includes('zero_use')),
      'a zero-use reading',
    );
    assert.ok(
      q.items.some((i) => i.kind === 'estimate'),
      'an estimate',
    );
    assert.equal(q.ready, false);
    f.close();
  });

  test('shows the cases the guided path needs: arrears, a disconnection, a reconnection, an open dispute, faults', async () => {
    const f = await seeded();
    const d = disconnectionView(f.ctx, f.treasurer);
    const listed = d.candidates.map((c) => c.accountNo);
    // Who else is listed depends on the date (a recent unpaid bill becomes overdue as time passes); these two always are.
    assert.ok(
      ['KJ-0106', 'KJ-0205'].every((a) => listed.includes(a)),
      listed.join(','),
    );
    assert.ok(!listed.includes('KJ-0207') && !listed.includes('KJ-0306'));
    assert.deepEqual(
      d.readyToReconnect.map((c) => c.accountNo),
      ['KJ-0207'],
    );
    assert.deepEqual(
      d.waitingForPayment.map((c) => c.accountNo),
      ['KJ-0306'],
    );
    const dash = dashboard(f.ctx, f.manager);
    assert.equal(dash.counts.openDisputes, 1);
    assert.equal(dash.counts.openFaults, 2);
    assert.equal(dash.counts.pendingAdjustments, 1);
    assert.ok(dash.figures.billed === 0, 'nothing billed yet this month');
    f.close();
  });

  test('past months show believable non-revenue water around 30 %', async () => {
    const f = await seeded();
    const trend = dashboard(f.ctx, f.manager).trend.filter((t) => t.status === 'closed');
    assert.equal(trend.length, 3);
    for (const t of trend) {
      assert.ok(t.nrw !== null);
      assert.ok(
        (t.nrw?.lossTenths ?? 0) >= 240 && (t.nrw?.lossTenths ?? 0) <= 340,
        `loss ${t.nrw?.lossTenths}`,
      );
    }
    f.close();
  });
});
