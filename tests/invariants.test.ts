import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import { AppError } from '../src/shared/errors.ts';
import { verifyAuditChain } from '../src/server/audit.ts';
import { ledgerIsSound, verifyLedger } from '../src/server/journal.ts';
import { balanceOf } from '../src/server/queries.ts';
import { decideAdjustment, requestAdjustment } from '../src/server/services/adjustments.ts';
import { statementEntries } from '../src/server/services/accounts.ts';
import { importStatement } from '../src/server/services/imports.ts';
import { billMonth, closeMonth, fixture, payAccount, type Fixture } from './helpers.ts';

const ACCOUNTS = ['KJ-0101', 'KJ-0102', 'KJ-0103', 'KJ-0201'];

type Op =
  | { t: 'month'; uses: number[] }
  | { t: 'pay'; who: number; amount: number }
  | { t: 'unknown'; amount: number }
  | { t: 'adjust'; who: number; amount: number; credit: boolean }
  | { t: 'statement'; who: number; amount: number };

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    t: fc.constant('month' as const),
    uses: fc.array(fc.integer({ min: 0, max: 60 }), { minLength: 4, maxLength: 4 }),
  }),
  fc.record({
    t: fc.constant('pay' as const),
    who: fc.integer({ min: 0, max: 3 }),
    amount: fc.integer({ min: 1, max: 3_000 }),
  }),
  fc.record({ t: fc.constant('unknown' as const), amount: fc.integer({ min: 1, max: 500 }) }),
  fc.record({
    t: fc.constant('adjust' as const),
    who: fc.integer({ min: 0, max: 3 }),
    amount: fc.integer({ min: 1, max: 200 }),
    credit: fc.boolean(),
  }),
  fc.record({
    t: fc.constant('statement' as const),
    who: fc.integer({ min: 0, max: 3 }),
    amount: fc.integer({ min: 1, max: 900 }),
  }),
);

let n = 0;
function apply(f: Fixture, o: Op, state: { billed: boolean }): void {
  const account = ACCOUNTS[(o as { who?: number }).who ?? 0] as string;
  try {
    switch (o.t) {
      case 'month':
        if (state.billed) closeMonth(f);
        billMonth(f, Object.fromEntries(ACCOUNTS.map((a, i) => [a, o.uses[i] as number])));
        state.billed = true;
        break;
      case 'pay':
        payAccount(f, account, o.amount);
        break;
      case 'unknown':
        payAccount(f, null, o.amount);
        break;
      case 'adjust': {
        const r = requestAdjustment(f.ctx, f.treasurer, {
          connectionId: f.conn[account],
          direction: o.credit ? 'credit' : 'charge',
          kind: 'correction',
          amount: o.amount,
          reason: 'Property test adjustment',
        });
        decideAdjustment(f.ctx, f.manager, r.id, 'approve', 'Approved in the test');
        break;
      }
      case 'statement':
        importStatement(f.ctx, f.treasurer, {
          filename: 's.csv',
          text: `Receipt No.,Completion Time,Paid In,A/C No.\nPT${String(++n).padStart(8, '0')},2026-11-19 09:00,${o.amount},${account}\n`,
        });
        break;
    }
  } catch (e) {
    if (!(e instanceof AppError)) throw e; // a refusal is fine; a crash is not
  }
}

describe('the books after any sequence of operations', () => {
  test('property: the journal balances and agrees with bills, payments and adjustments; receipts have no gap; allocations equal payments', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 14 }), async (ops) => {
        const f = await fixture();
        const state = { billed: false };
        for (const o of ops) apply(f, o, state);

        const report = verifyLedger(f.ctx);
        assert.ok(ledgerIsSound(report), JSON.stringify(report));

        // gapless receipts
        const nums = f.ctx.db
          .all<{ number: number }>('SELECT number FROM receipts ORDER BY number')
          .map((r) => r.number);
        nums.forEach((v, i) => assert.equal(v, i + 1));

        // allocations equal the payments they cover, and a payment has at most one allocation
        const bad = f.ctx.db.one<{ n: number }>(
          'SELECT COUNT(*) AS n FROM allocations a JOIN payments p ON p.id = a.payment_id WHERE a.amount <> p.amount',
        )?.n;
        assert.equal(bad, 0);
        const identified = f.ctx.db.one<{ n: number }>(
          'SELECT COALESCE(SUM(p.amount), 0) AS n FROM payments p JOIN allocations a ON a.payment_id = p.id',
        )?.n;
        const allocated = f.ctx.db.one<{ n: number }>(
          'SELECT COALESCE(SUM(amount), 0) AS n FROM allocations',
        )?.n;
        assert.equal(allocated, identified);

        // balance = billed + adjustments - allocated, and the statement's running balance agrees
        for (const a of ACCOUNTS) {
          const id = f.conn[a] as number;
          const b = balanceOf(f.ctx, id);
          assert.equal(b.balance, b.billed + b.charges - b.credits - b.paid);
          const entries = statementEntries(f.ctx, id);
          assert.equal(entries.at(-1)?.balance ?? 0, b.balance);
        }

        // bill lines sum to the bill total
        const off = f.ctx.db.one<{ n: number }>(
          'SELECT COUNT(*) AS n FROM bills b WHERE b.total <> (SELECT COALESCE(SUM(amount), 0) FROM bill_lines WHERE bill_id = b.id)',
        )?.n;
        assert.equal(off, 0);

        assert.equal(verifyAuditChain(f.ctx), null);
        f.close();
      }),
      { numRuns: 30 },
    );
  });
});
