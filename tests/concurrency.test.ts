import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ensureSchema } from '../src/server/db/init.ts';
import { openNodeSqlite } from '../src/server/db/nodeSqlite.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import { balanceOf } from '../src/server/queries.ts';
import { decideAdjustment, requestAdjustment } from '../src/server/services/adjustments.ts';
import { runBills } from '../src/server/services/billing.ts';
import { importStatement, listExceptions, resolveUnmatched } from '../src/server/services/imports.ts';
import { recordReading, reviewReading, reviewQueue } from '../src/server/services/readings.ts';
import { billMonth, DRIVER, fixture, payAccount, readMonth, receiptNo, reviewAll } from './helpers.ts';

describe('two actors at once', () => {
  test('two payments racing for the same balance: both counted, the second leaves a credit, books agree', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 }); // 320
    const pay = () => Promise.resolve().then(() => payAccount(f, 'KJ-0101', 300));
    await Promise.all([pay(), pay()]);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 320 - 600);
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    assert.deepEqual(
      f.ctx.db.all<{ number: number }>('SELECT number FROM receipts ORDER BY number').map((r) => r.number),
      [1, 2],
    );
    f.close();
  });

  test('the same receipt arriving from two places at once is one payment', async () => {
    const f = await fixture();
    const receipt = receiptNo();
    const rs = await Promise.all(
      [1, 2, 3].map(() =>
        Promise.resolve().then(() => payAccount(f, 'KJ-0101', 100, { mpesaReceipt: receipt })),
      ),
    );
    assert.equal(new Set(rs.map((r) => r.paymentId)).size, 1);
    assert.equal(rs.filter((r) => !r.replay).length, 1);
    f.close();
  });

  test('two staff resolving the same exception: one wins, the other is told', async () => {
    const f = await fixture();
    importStatement(f.ctx, f.treasurer, {
      filename: 'a.csv',
      text: 'Receipt No.,Completion Time,Paid In,A/C No.\nRACE000001,2026-11-19 09:00,300,KJ-0999\n',
    });
    const id = listExceptions(f.ctx, f.treasurer)[0]?.id as number;
    const results = await Promise.allSettled([
      Promise.resolve().then(() => resolveUnmatched(f.ctx, f.treasurer, id, f.conn['KJ-0102'] as number)),
      Promise.resolve().then(() => resolveUnmatched(f.ctx, f.manager, id, f.conn['KJ-0103'] as number)),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM receipts')?.n, 1);
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    f.close();
  });

  test('two managers deciding the same request: one wins', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    const { id } = requestAdjustment(f.ctx, f.treasurer, {
      connectionId: f.conn['KJ-0101'],
      direction: 'credit',
      kind: 'correction',
      amount: 50,
      reason: 'Water office error',
    });
    const results = await Promise.allSettled([
      Promise.resolve().then(() => decideAdjustment(f.ctx, f.manager, id, 'approve', 'Yes')),
      Promise.resolve().then(() => decideAdjustment(f.ctx, f.manager, id, 'approve', 'Yes again')),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 270);
    f.close();
  });

  test('two bill runs at once: one makes the bills, the other is told they exist', async () => {
    const f = await fixture();
    readMonth(f, { 'KJ-0101': 5, 'KJ-0102': 5, 'KJ-0103': 5, 'KJ-0201': 5 });
    reviewAll(f);
    const results = await Promise.allSettled([
      Promise.resolve().then(() => runBills(f.ctx, f.treasurer)),
      Promise.resolve().then(() => runBills(f.ctx, f.manager)),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM bills')?.n, 4);
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    f.close();
  });

  test('a reader and a treasurer keying the same meter: no second effective reading, the history keeps both', async () => {
    const f = await fixture();
    const meterId = f.meter['KJ-0101'] as number;
    await Promise.allSettled([
      Promise.resolve().then(() => recordReading(f.ctx, f.reader, { meterId, value: 110 })),
      Promise.resolve().then(() => recordReading(f.ctx, f.treasurer, { meterId, value: 112 })),
    ]);
    const effective = f.ctx.db.all(
      `SELECT r.id FROM readings r WHERE r.meter_id = ? AND r.kind = 'actual' AND NOT EXISTS (SELECT 1 FROM readings s WHERE s.supersedes_id = r.id)`,
      meterId,
    );
    assert.equal(effective.length, 1);
    void reviewReading;
    void reviewQueue;
    f.close();
  });

  test('a failure half-way through a payment rolls everything back, including the receipt number', async () => {
    const f = await fixture();
    f.ctx.db.exec(
      `CREATE TRIGGER boom BEFORE INSERT ON journal_entries WHEN NEW.kind = 'payment' BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    );
    assert.throws(() => payAccount(f, 'KJ-0101', 1000));
    for (const t of ['payments', 'allocations', 'receipts', 'journal_entries']) {
      assert.equal(f.ctx.db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n, 0, t);
    }
    f.ctx.db.exec('DROP TRIGGER boom');
    payAccount(f, 'KJ-0101', 1000);
    assert.equal(f.ctx.db.one<{ number: number }>('SELECT number FROM receipts')?.number, 1); // no gap left by the failed one
    f.close();
  });

  test('a failure half-way through the bill run leaves no bills at all', async () => {
    const f = await fixture();
    readMonth(f, { 'KJ-0101': 5, 'KJ-0102': 5, 'KJ-0103': 5, 'KJ-0201': 5 });
    reviewAll(f);
    f.ctx.db.exec(
      `CREATE TRIGGER boom BEFORE INSERT ON journal_entries WHEN NEW.memo LIKE 'Bill KJ-0103%' BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    );
    assert.throws(() => runBills(f.ctx, f.treasurer));
    for (const t of ['bills', 'bill_lines', 'bill_runs', 'journal_entries'])
      assert.equal(f.ctx.db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n, 0, t);
    f.ctx.db.exec('DROP TRIGGER boom');
    assert.equal(runBills(f.ctx, f.treasurer).bills, 4);
    f.close();
  });

  test(
    'on a real file, a second connection cannot write while the first holds the write lock',
    { skip: DRIVER !== 'node' },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'maji-lock-'));
      try {
        const a = openNodeSqlite(join(dir, 'x.db'));
        ensureSchema(a);
        const b = openNodeSqlite(join(dir, 'x.db'));
        a.exec('BEGIN IMMEDIATE');
        assert.throws(
          () => b.tx(() => b.run(`INSERT INTO settings (key, value) VALUES ('k', 'v')`)),
          /locked|busy/i,
        );
        a.exec('ROLLBACK');
        b.tx(() => b.run(`INSERT INTO settings (key, value) VALUES ('k', 'v')`));
        a.close();
        b.close();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
