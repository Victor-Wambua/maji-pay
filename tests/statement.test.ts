import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseCsv, toCsv } from '../src/domain/csv.ts';
import { LIMITS, parseStatement, StatementError } from '../src/domain/statement.ts';

const HEADER =
  'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,A/C No.,Other Party Info';

describe('parseStatement', () => {
  test('reads a normal row: receipt, Nairobi time, whole shillings, account text, masked payer', () => {
    const r = parseStatement(
      `${HEADER}\nSJK1A2B3C4,2026-03-10 08:15:30,Pay Bill,Completed,"3,500.00",,1034,2547****111 - SYNTH`,
    );
    assert.deepEqual(r.invalid, []);
    assert.equal(r.rows.length, 1);
    const row = r.rows[0]!;
    assert.equal(row.receipt, 'SJK1A2B3C4');
    assert.equal(row.amount, 3500);
    assert.equal(row.accountRaw, '1034');
    assert.equal(row.payerMasked, '2547****111');
    assert.equal(new Date(row.completedAt).toISOString(), '2026-03-10T05:15:30.000Z');
    assert.ok(!JSON.stringify(row).includes('SYNTH'), 'a payer name is never kept');
  });

  test('skips money out, failed rows and rows with nothing paid in, with a reason', () => {
    const r = parseStatement(
      [
        HEADER,
        'SJK1A2B3C5,2026-03-10 09:00,x,Failed,100,,1034,',
        'SJK1A2B3C6,2026-03-10 09:00,x,Completed,,200,1034,',
        'SJK1A2B3C7,2026-03-10 09:00,x,Completed,,,1034,',
      ].join('\n'),
    );
    assert.equal(r.rows.length, 0);
    assert.equal(r.skipped.length, 3);
    assert.match(r.skipped[0]!.reason, /not Completed/);
    assert.match(r.skipped[1]!.reason, /going out/);
  });

  test('reports unreadable rows with their line number instead of dropping them', () => {
    const r = parseStatement(
      [
        HEADER,
        'short,2026-03-10 09:00,x,Completed,100,,1034,',
        'SJK1A2B3C8,2026-03-10 09:00,x,Completed,100.50,,1034,',
        'SJK1A2B3C9,2026-03-10 09:00,x,Completed,abc,,1034,',
        'SJK1A2B3CA,not a date,x,Completed,100,,1034,',
      ].join('\n'),
    );
    assert.deepEqual(
      r.invalid.map((p) => p.line),
      [2, 3, 4, 5],
    );
    assert.match(r.invalid[1]!.reason, /cents/);
  });

  test('accepts the aliases and a different date layout, and a missing phone', () => {
    const r = parseStatement('Receipt,Date,Amount,Account\nSJK1A2B3CB,10/03/2026 14:05,"1,000",adm 1034');
    assert.equal(r.rows[0]?.amount, 1000);
    assert.equal(r.rows[0]?.accountRaw, 'adm 1034');
    assert.equal(r.rows[0]?.payerMasked, null);
  });

  test('names the missing columns, and refuses empty, oversize and over-long input', () => {
    assert.throws(
      () => parseStatement('Foo,Bar\n1,2'),
      /must name these columns: Receipt No\., Completion Time/,
    );
    assert.throws(() => parseStatement(''), StatementError);
    assert.throws(() => parseStatement('x'.repeat(LIMITS.maxBytes + 1)), /larger than/);
    const many = HEADER + '\n' + Array.from({ length: LIMITS.maxRows + 1 }, () => 'a').join('\n');
    assert.throws(() => parseStatement(many), /more than/);
  });
});

describe('csv', () => {
  test('parses quotes, doubled quotes, CRLF, embedded newlines and a BOM', () => {
    assert.deepEqual(parseCsv('﻿a,"b,1","c ""q"""\r\nx,"y\nz",\r\n\r\n'), [
      ['a', 'b,1', 'c "q"'],
      ['x', 'y\nz', ''],
    ]);
  });

  test('writes cells that a spreadsheet cannot run as a formula', () => {
    const csv = toCsv(
      ['name', 'n'],
      [
        ['=HYPERLINK("x")', 5],
        ['plain', null],
        ['a,b', undefined],
      ],
    );
    assert.equal(csv, 'name,n\r\n"\'=HYPERLINK(""x"")",5\r\nplain,\r\n"a,b",\r\n');
  });
});
