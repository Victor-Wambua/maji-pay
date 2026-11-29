import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { audit, verifyAuditChain } from '../src/server/audit.ts';
import { billMonth, fixture, payAccount } from './helpers.ts';

/** Every table nobody may UPDATE or DELETE. A row is read from each and the attempt must be refused by the database. */
const TABLES = [
  'readings',
  'reading_reviews',
  'round_submissions',
  'meters',
  'tariffs',
  'tariff_bands',
  'bill_runs',
  'bills',
  'bill_lines',
  'payments',
  'allocations',
  'receipts',
  'journal_entries',
  'journal_lines',
  'audit_log',
  'imports',
] as const;

describe('append-only tables', () => {
  for (const table of TABLES) {
    test(`${table}: no UPDATE and no DELETE`, async () => {
      const f = await fixture();
      billMonth(f, { 'KJ-0101': 5 });
      payAccount(f, 'KJ-0101', 100);
      f.ctx.db.run(
        `INSERT INTO imports (filename, sha256, uploaded_by, uploaded_at, rows_total, rows_applied, rows_duplicate, rows_exception, rows_skipped, rows_invalid) VALUES ('a', 'b', 1, 0, 0, 0, 0, 0, 0, 0)`,
      );
      f.ctx.db.run(
        `INSERT INTO reading_reviews (reading_id, note, reviewed_by, reviewed_at) VALUES (1, 'note ok', 1, 0)`,
      );
      const id = f.ctx.db.one<{ id: number }>(`SELECT id FROM ${table} LIMIT 1`)?.id;
      assert.ok(id !== undefined, `${table} has a row`);
      assert.throws(() => f.ctx.db.run(`DELETE FROM ${table} WHERE id = ?`, id as number), /append-only/);
      const col =
        table === 'audit_log'
          ? 'action'
          : table === 'imports'
            ? 'filename'
            : table === 'journal_lines'
              ? 'debit'
              : table === 'receipts'
                ? 'number'
                : table === 'payments'
                  ? 'amount'
                  : 'id';
      assert.throws(
        () => f.ctx.db.run(`UPDATE ${table} SET ${col} = ${col} WHERE id = ?`, id as number),
        /append-only/,
      );
      f.close();
    });
  }
});

describe('the audit log is a hash chain', () => {
  test('is intact after normal use', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    assert.equal(verifyAuditChain(f.ctx), null);
    f.close();
  });

  test('an edit made behind the application’s back is found, with the line where it starts', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    const n = f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')?.n as number;
    f.ctx.db.exec('DROP TRIGGER audit_log_no_update');
    const target = Math.floor(n / 2);
    f.ctx.db.run(`UPDATE audit_log SET detail = '{"tampered":true}' WHERE id = ?`, target);
    assert.equal(verifyAuditChain(f.ctx), target);
    f.close();
  });

  test('records who did what and never a phone number or a PIN', async () => {
    const f = await fixture();
    audit(f.ctx, f.treasurer, 'test.action', 'thing', 1, { amount: 5 });
    const text = f.ctx.db
      .all<{ detail: string }>('SELECT detail FROM audit_log')
      .map((r) => r.detail)
      .join(' ');
    assert.doesNotMatch(text, /0700|2547\d|pin/i);
    f.close();
  });
});
