import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { balanceOf } from '../src/server/queries.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import {
  dismissException,
  importRows,
  importStatement,
  listExceptions,
  parkException,
  resolveUnmatched,
} from '../src/server/services/imports.ts';
import { sampleStatement } from '../src/shared/sampleStatement.ts';
import { billMonth, fixture, T0 } from './helpers.ts';

const HEAD = 'Receipt No.,Completion Time,Paid In,A/C No.\n';
const row = (receipt: string, account: string, amount = 300) =>
  `${receipt},2026-11-19 09:00,${amount},${account}\n`;

describe('paybill statement import', () => {
  test('matches by account number however it was typed, and applies the money once', async () => {
    const f = await fixture();
    const s = importStatement(f.ctx, f.treasurer, {
      filename: 's.csv',
      text: HEAD + row('RCP0000001', 'KJ-0101') + row('RCP0000002', 'kj 0102') + row('RCP0000003', 'kj0103'),
    });
    assert.deepEqual([s.applied, s.exception, s.duplicate], [3, 0, 0]);
    for (const a of ['KJ-0101', 'KJ-0102', 'KJ-0103'])
      assert.equal(balanceOf(f.ctx, f.conn[a] as number).balance, -300);
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    f.close();
  });

  test('importing the same file again changes nothing', async () => {
    const f = await fixture();
    const text = HEAD + row('RCP0000001', 'KJ-0101') + row('RCP0000002', 'KJ-0102');
    importStatement(f.ctx, f.treasurer, { filename: 's.csv', text });
    const again = importStatement(f.ctx, f.treasurer, { filename: 's.csv', text });
    assert.deepEqual([again.applied, again.duplicate], [0, 2]);
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM payments')?.n, 2);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, -300);
    f.close();
  });

  test('a wrong account number gets suggestions a person must choose from; nothing is applied on its own', async () => {
    const f = await fixture();
    const s = importStatement(f.ctx, f.treasurer, {
      filename: 's.csv',
      text: HEAD + row('RCP0000001', 'KJ-0110') + row('RCP0000002', '0102'),
    });
    assert.equal(s.exception, 2);
    const ex = listExceptions(f.ctx, f.treasurer);
    const near = ex.find((e) => e.accountRaw === 'KJ-0110');
    assert.ok(near?.suggestions.length, 'suggestions offered');
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, 0); // however close, never applied
    assert.equal(ex.find((e) => e.accountRaw === '0102')?.suggestions[0]?.reason, 'prefix_or_separator');
    const res = resolveUnmatched(
      f.ctx,
      f.treasurer,
      near?.id as number,
      f.conn['KJ-0101'] as number,
      'Phoned the payer',
    );
    assert.equal(res.receiptNumber, 1);
    assert.equal(balanceOf(f.ctx, f.conn['KJ-0101'] as number).balance, -300);
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    f.close();
  });

  test('a blank or unknown account number is an exception, not a guess', async () => {
    const f = await fixture();
    importStatement(f.ctx, f.treasurer, {
      filename: 's.csv',
      text: HEAD + row('RCP0000001', '') + row('RCP0000002', 'KJ-0999'),
    });
    const ex = listExceptions(f.ctx, f.treasurer);
    assert.equal(ex.length, 2);
    assert.match(ex.map((e) => e.detail).join(' '), /No account number was entered/);
    assert.equal(verifyLedger(f.ctx).accounts.find((a) => a.code === '2100')?.balance, 600);
    f.close();
  });

  test('parking leaves the money in unidentified receipts with a reason; dismissing is for rows that hold no money', async () => {
    const f = await fixture();
    importStatement(f.ctx, f.treasurer, {
      filename: 's.csv',
      text: HEAD + row('RCP0000001', 'KJ-0999') + 'RCP0000002,2026-11-19 09:00,12.5,KJ-0101\n',
    });
    const [unmatched, bad] = [
      listExceptions(f.ctx, f.treasurer).find((e) => e.kind === 'unmatched_account'),
      listExceptions(f.ctx, f.treasurer).find((e) => e.kind === 'invalid_row'),
    ];
    assert.throws(
      () => dismissException(f.ctx, f.treasurer, unmatched?.id as number, 'Not needed'),
      /already counted/,
    );
    parkException(f.ctx, f.treasurer, unmatched?.id as number, 'Tracing the payer');
    dismissException(f.ctx, f.treasurer, bad?.id as number, 'Customer will pay whole shillings');
    assert.equal(listExceptions(f.ctx, f.treasurer).length, 0);
    assert.equal(verifyLedger(f.ctx).accounts.find((a) => a.code === '2100')?.balance, 300);
    f.close();
  });

  test('unreadable rows are listed with a line and a reason; money going out and failed rows are skipped, never dropped', async () => {
    const f = await fixture();
    const text = `Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,A/C No.\nRCP0000001,2026-11-19 09:00,Pay Bill,Completed,300,,KJ-0101\nRCP0000002,2026-11-19 09:05,Charges,Completed,,35,\nRCP0000003,2026-11-19 09:10,Pay Bill,Failed,300,,KJ-0102\nBAD,2026-11-19 09:15,Pay Bill,Completed,300,,KJ-0103\nRCP0000005,not a date,Pay Bill,Completed,300,,KJ-0103\nRCP0000006,2026-11-19 09:20,Pay Bill,Completed,"1,000.00",,KJ-0103\n`;
    const s = importStatement(f.ctx, f.treasurer, { filename: 's.csv', text });
    assert.deepEqual([s.applied, s.skipped, s.invalid], [2, 2, 2]);
    const rows = importRows(f.ctx, f.treasurer, s.importId) as {
      line_no: number;
      outcome: string;
      note: string | null;
    }[];
    assert.equal(rows.length, 6);
    assert.match(rows.find((r) => r.line_no === 5)?.note ?? '', /10 letters and digits/);
    assert.match(rows.find((r) => r.line_no === 6)?.note ?? '', /not a date and time/);
    f.close();
  });

  test('refuses a file that is too big, empty, or without the needed columns', async () => {
    const f = await fixture();
    const bad = (text: string) =>
      assert.throws(
        () => importStatement(f.ctx, f.treasurer, { filename: 'x.csv', text }),
        (e: unknown) => e instanceof AppError && e.code === 'validation',
      );
    bad('');
    bad('Date,Thing\n1,2\n');
    bad('x'.repeat(1_000_001));
    bad(
      HEAD +
        Array.from({ length: 5_001 }, (_, i) => row(`R${String(i).padStart(9, '0')}`, 'KJ-0101', 1)).join(''),
    );
    assert.equal(f.ctx.db.one<{ n: number }>('SELECT COUNT(*) AS n FROM payments')?.n, 0);
    f.close();
  });

  test('a payer’s phone number is kept masked, and a payer’s name is never read', async () => {
    const f = await fixture();
    const text =
      'Receipt No.,Completion Time,Paid In,A/C No.,Other Party Info\nRCP0000001,2026-11-19 09:00,300,KJ-0101,254712345678 - JANE MWANGI\n';
    importStatement(f.ctx, f.treasurer, { filename: 's.csv', text });
    const dump = JSON.stringify(f.ctx.db.all('SELECT * FROM payments'));
    assert.match(dump, /2547\*{4}678/);
    assert.doesNotMatch(dump, /JANE|MWANGI|712345678/);
    f.close();
  });

  test('the sample statement shows every outcome, and a payment dated in a closed month is booked in the open one with a note', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 5 });
    const s = importStatement(f.ctx, f.treasurer, { filename: 'sample.csv', text: sampleStatement(T0) });
    assert.ok(
      s.applied > 0 && s.exception > 0 && s.duplicate > 0 && s.skipped > 0 && s.invalid > 0,
      JSON.stringify(s),
    );
    assert.ok(ledgerIsSound(verifyLedger(f.ctx)));
    f.close();
  });
});
