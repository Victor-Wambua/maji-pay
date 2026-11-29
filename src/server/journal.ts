import { AppError } from '../shared/errors.ts';
import { actorLabel, type Actor, type Ctx } from './context.ts';

export type AccountCode = '1000' | '1100' | '2100' | '4000' | '4100' | '5000';

export interface PostLine {
  account: AccountCode;
  debit?: number;
  credit?: number;
}

/**
 * Posts one balanced journal entry. The entry declares its total up front; a trigger refuses any line that would
 * take either side past that total, and this function refuses to finish unless both sides equal it exactly (SQLite
 * has no deferred constraints, so the trigger is the upper bound and this is the equality).
 */
export function post(
  ctx: Ctx,
  actor: Actor,
  entry: { kind: string; refType: string; refId: number; memo: string },
  lines: PostLine[],
): number {
  const used = lines.filter((l) => (l.debit ?? 0) > 0 || (l.credit ?? 0) > 0);
  const debit = used.reduce((a, l) => a + (l.debit ?? 0), 0);
  const credit = used.reduce((a, l) => a + (l.credit ?? 0), 0);
  if (debit !== credit || debit <= 0) {
    throw new AppError('invariant', 'The journal entry does not balance. Nothing was changed.');
  }
  const { lastId } = ctx.db.run(
    `INSERT INTO journal_entries (kind, ref_type, ref_id, memo, total, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    entry.kind,
    entry.refType,
    entry.refId,
    entry.memo,
    debit,
    ctx.clock.now(),
    actorLabel(actor),
  );
  for (const l of used) {
    ctx.db.run(
      'INSERT INTO journal_lines (entry_id, account, debit, credit) VALUES (?, ?, ?, ?)',
      lastId,
      l.account,
      l.debit ?? 0,
      l.credit ?? 0,
    );
  }
  const check = ctx.db.one<{ d: number; c: number }>(
    'SELECT SUM(debit) AS d, SUM(credit) AS c FROM journal_lines WHERE entry_id = ?',
    lastId,
  );
  if (check?.d !== debit || check?.c !== credit) {
    throw new AppError('invariant', 'The journal entry did not store completely. Nothing was changed.');
  }
  return lastId;
}

export interface LedgerReport {
  balanced: boolean;
  debit: number;
  credit: number;
  unbalancedEntries: number[];
  /** Does the journal agree with the tables it summarises? Each is true when the two sides match. */
  receivableMatchesAccounts: boolean;
  salesMatchBills: boolean;
  cashMatchesPayments: boolean;
  suspenseMatchesUnidentified: boolean;
  billLinesMatchBills: boolean;
  accounts: { code: string; name: string; type: string; balance: number }[];
}

const sum = (ctx: Ctx, sql: string): number => ctx.db.one<{ n: number }>(sql)?.n ?? 0;

/**
 * Re-derives the books from first principles and compares. "Balanced" alone is not enough: the journal must also
 * agree with the bills, adjustments and payments it describes. The dashboard shows the result; the tests call it
 * after random sequences of operations.
 */
export function verifyLedger(ctx: Ctx): LedgerReport {
  const db = ctx.db;
  const totals = db.one<{ d: number; c: number }>(
    'SELECT COALESCE(SUM(debit), 0) AS d, COALESCE(SUM(credit), 0) AS c FROM journal_lines',
  ) as { d: number; c: number };
  const unbalanced = db.all<{ entry_id: number }>(
    'SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING SUM(debit) <> SUM(credit)',
  );
  const accounts = db
    .all<{ code: string; name: string; type: string; normal: string; debit: number; credit: number }>(
      'SELECT * FROM account_balances ORDER BY code',
    )
    .map((a) => ({
      code: a.code,
      name: a.name,
      type: a.type,
      balance: a.normal === 'debit' ? a.debit - a.credit : a.credit - a.debit,
    }));
  const bal = (code: string) => accounts.find((a) => a.code === code)?.balance ?? 0;

  const owed = sum(
    ctx,
    'SELECT COALESCE(SUM(billed + charges - credits - paid), 0) AS n FROM connection_balances',
  );
  const billed = sum(ctx, 'SELECT COALESCE(SUM(total), 0) AS n FROM bills');
  const fees = sum(
    ctx,
    `SELECT COALESCE(SUM(amount), 0) AS n FROM adjustments WHERE status = 'approved' AND kind = 'reconnection_fee'`,
  );
  const correctionCharges = sum(
    ctx,
    `SELECT COALESCE(SUM(amount), 0) AS n FROM adjustments WHERE status = 'approved' AND kind = 'correction' AND direction = 'charge'`,
  );
  const creditAdj = sum(
    ctx,
    `SELECT COALESCE(SUM(amount), 0) AS n FROM adjustments WHERE status = 'approved' AND direction = 'credit'`,
  );
  const cash = sum(ctx, 'SELECT COALESCE(SUM(amount), 0) AS n FROM payments');
  const unidentified = sum(
    ctx,
    'SELECT COALESCE(SUM(p.amount), 0) AS n FROM payments p WHERE NOT EXISTS (SELECT 1 FROM allocations a WHERE a.payment_id = p.id)',
  );
  const linesOff = sum(
    ctx,
    'SELECT COUNT(*) AS n FROM bills b WHERE b.total <> (SELECT COALESCE(SUM(amount), 0) FROM bill_lines WHERE bill_id = b.id)',
  );

  return {
    balanced: totals.d === totals.c && unbalanced.length === 0,
    debit: totals.d,
    credit: totals.c,
    unbalancedEntries: unbalanced.map((u) => u.entry_id),
    receivableMatchesAccounts: bal('1100') === owed,
    salesMatchBills:
      bal('4000') === billed + correctionCharges && bal('4100') === fees && bal('5000') === creditAdj,
    cashMatchesPayments: bal('1000') === cash,
    suspenseMatchesUnidentified: bal('2100') === unidentified,
    billLinesMatchBills: linesOff === 0,
    accounts,
  };
}

export function ledgerIsSound(r: LedgerReport): boolean {
  return (
    r.balanced &&
    r.receivableMatchesAccounts &&
    r.salesMatchBills &&
    r.cashMatchesPayments &&
    r.suspenseMatchesUnidentified &&
    r.billLinesMatchBills
  );
}
