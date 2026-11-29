import { normaliseAccount, suggest, type Suggestion } from '../../domain/fuzzy.ts';
import { parseStatement, StatementError } from '../../domain/statement.ts';
import { AppError } from '../../shared/errors.ts';
import { formatPeriod, periodOf } from '../../shared/time.ts';
import { audit } from '../audit.ts';
import { OFFICE, OFFICE_AND_VIEWER, requireStaff, type Actor, type Ctx } from '../context.ts';
import { sha256Hex } from '../crypto.ts';
import { cleanText, connectionByAccount, openPeriod } from '../queries.ts';
import { allocatePayment, recordPayment } from './payments.ts';

export interface ImportSummary {
  importId: number;
  rows: number;
  applied: number;
  duplicate: number;
  exception: number;
  skipped: number;
  invalid: number;
}

type RowOutcome = 'applied' | 'duplicate' | 'exception' | 'skipped' | 'invalid';

interface PendingException {
  kind: 'unmatched_account' | 'invalid_row';
  paymentId: number | null;
  receipt: string | null;
  amount: number | null;
  accountRaw: string | null;
  detail: string;
  suggestions: unknown[];
}

const compactSuggestion = (s: Suggestion) => ({
  connectionId: s.id,
  account: s.account,
  distance: s.distance,
  reason: s.reason,
  ambiguous: s.ambiguous,
});

/**
 * Applies a paybill statement. A row is applied on its own only when the account text equals an account number
 * (ignoring case, spaces and dashes). Anything else is recorded as received but unidentified, with suggestions for a
 * person to choose from: a suggestion is never applied on its own, however close. Importing the same file again
 * changes nothing: a receipt already on the books is a duplicate, which is also how a prompt payment that appears on
 * the statement is recognised as the same money.
 */
export function importStatement(
  ctx: Ctx,
  actor: Actor,
  input: { filename: string; text: string },
): ImportSummary {
  const staff = requireStaff(actor, OFFICE);
  let parsed;
  try {
    parsed = parseStatement(input.text);
  } catch (err) {
    if (err instanceof StatementError) throw new AppError('validation', err.message, { field: 'file' });
    throw err;
  }
  const filename =
    input.filename
      .trim()
      .replace(/[\u0000-\u001f]/g, ' ')
      .slice(0, 80) || 'statement.csv';

  return ctx.db.tx(() => {
    const open = openPeriod(ctx);
    const importId = ctx.db.one<{ n: number }>('SELECT COALESCE(MAX(id), 0) + 1 AS n FROM imports')?.n ?? 1;
    const outcomes: {
      line: number;
      receipt: string | null;
      amount: number | null;
      account: string | null;
      outcome: RowOutcome;
      paymentId: number | null;
      note: string | null;
    }[] = [];
    const pending: PendingException[] = [];
    const candidates = ctx.db
      .all<{ id: number; account_no: string }>(
        `SELECT id, account_no FROM connections WHERE status = 'active'`,
      )
      .map((c) => ({ id: c.id, account: c.account_no }));

    for (const row of parsed.rows) {
      const connection = connectionByAccount(ctx, row.accountRaw);
      const rowPeriod = periodOf(row.completedAt);
      const rec = recordPayment(ctx, actor, {
        channel: 'paybill',
        provider: 'statement',
        amount: row.amount,
        externalId: null,
        mpesaReceipt: row.receipt,
        payerMasked: row.payerMasked,
        accountRef: row.accountRaw,
        connectionId: connection?.id ?? null,
        requestId: null,
        importId,
        receivedAt: row.completedAt,
        note:
          rowPeriod === open
            ? null
            : `Paid in ${formatPeriod(rowPeriod)}; booked in ${formatPeriod(open)} because the earlier month is closed.`,
      });
      const base = {
        line: row.line,
        receipt: row.receipt,
        amount: row.amount,
        account: row.accountRaw,
        paymentId: rec.paymentId,
      };
      if (rec.replay) {
        outcomes.push({ ...base, outcome: 'duplicate', note: 'This receipt is already recorded.' });
      } else if (connection) {
        outcomes.push({ ...base, outcome: 'applied', note: null });
      } else {
        pending.push({
          kind: 'unmatched_account',
          paymentId: rec.paymentId,
          receipt: row.receipt,
          amount: row.amount,
          accountRaw: row.accountRaw,
          detail:
            normaliseAccount(row.accountRaw) === ''
              ? 'No account number was entered.'
              : `No account has the number "${row.accountRaw}".`,
          suggestions: suggest(row.accountRaw, candidates).map(compactSuggestion),
        });
        outcomes.push({ ...base, outcome: 'exception', note: 'No matching account number.' });
      }
    }
    for (const bad of parsed.invalid) {
      pending.push({
        kind: 'invalid_row',
        paymentId: null,
        receipt: bad.receipt,
        amount: null,
        accountRaw: null,
        detail: `Line ${bad.line}: ${bad.reason}`,
        suggestions: [],
      });
      outcomes.push({
        line: bad.line,
        receipt: bad.receipt,
        amount: null,
        account: null,
        outcome: 'invalid',
        paymentId: null,
        note: bad.reason,
      });
    }
    for (const sk of parsed.skipped) {
      outcomes.push({
        line: sk.line,
        receipt: null,
        amount: null,
        account: null,
        outcome: 'skipped',
        paymentId: null,
        note: sk.reason,
      });
    }

    const count = (o: RowOutcome) => outcomes.filter((x) => x.outcome === o).length;
    ctx.db.run(
      `INSERT INTO imports (id, filename, sha256, uploaded_by, uploaded_at, rows_total, rows_applied, rows_duplicate, rows_exception, rows_skipped, rows_invalid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      importId,
      filename,
      sha256Hex(input.text),
      staff.id,
      ctx.clock.now(),
      outcomes.length,
      count('applied'),
      count('duplicate'),
      count('exception'),
      count('skipped'),
      count('invalid'),
    );
    for (const o of outcomes.sort((a, b) => a.line - b.line)) {
      ctx.db.run(
        'INSERT INTO import_rows (import_id, line_no, receipt, amount, account_raw, outcome, payment_id, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        importId,
        o.line,
        o.receipt,
        o.amount,
        o.account,
        o.outcome,
        o.paymentId,
        o.note,
      );
    }
    for (const e of pending) {
      // A bad row met again (same receipt, still open) is not raised twice.
      if (
        e.kind === 'invalid_row' &&
        e.receipt &&
        ctx.db.one(
          `SELECT 1 FROM exceptions WHERE kind = 'invalid_row' AND receipt = ? AND status = 'open'`,
          e.receipt,
        )
      ) {
        continue;
      }
      ctx.db.run(
        `INSERT INTO exceptions (kind, payment_id, import_id, receipt, amount, account_raw, detail, suggestions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        e.kind,
        e.paymentId,
        importId,
        e.receipt,
        e.amount,
        e.accountRaw,
        e.detail,
        JSON.stringify(e.suggestions),
        ctx.clock.now(),
      );
    }
    const summary: ImportSummary = {
      importId,
      rows: outcomes.length,
      applied: count('applied'),
      duplicate: count('duplicate'),
      exception: count('exception'),
      skipped: count('skipped'),
      invalid: count('invalid'),
    };
    audit(ctx, actor, 'import.done', 'import', importId, { ...summary });
    return summary;
  });
}

export interface ExceptionView {
  id: number;
  kind: string;
  status: string;
  receipt: string | null;
  amount: number | null;
  accountRaw: string | null;
  detail: string;
  createdAt: number;
  note: string | null;
  paymentId: number | null;
  requestId: number | null;
  suggestions: {
    connectionId: number;
    account: string;
    landmark: string;
    distance: number;
    reason: string;
    ambiguous: boolean;
  }[];
}

export function listExceptions(ctx: Ctx, actor: Actor, status: 'open' | 'all' = 'open'): ExceptionView[] {
  requireStaff(actor, OFFICE_AND_VIEWER);
  const rows = ctx.db.all<{
    id: number;
    kind: string;
    status: string;
    receipt: string | null;
    amount: number | null;
    account_raw: string | null;
    detail: string;
    suggestions: string;
    created_at: number;
    note: string | null;
    payment_id: number | null;
    request_id: number | null;
  }>(
    `SELECT * FROM exceptions ${status === 'open' ? `WHERE status = 'open'` : ''} ORDER BY id DESC LIMIT 200`,
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    receipt: r.receipt,
    amount: r.amount,
    accountRaw: r.account_raw,
    detail: r.detail,
    createdAt: r.created_at,
    note: r.note,
    paymentId: r.payment_id,
    requestId: r.request_id,
    suggestions: (
      JSON.parse(r.suggestions) as {
        connectionId: number;
        account: string;
        distance: number;
        reason: string;
        ambiguous: boolean;
      }[]
    ).flatMap((s) => {
      const c = ctx.db.one<{ landmark: string }>(
        'SELECT landmark FROM connections WHERE id = ?',
        s.connectionId,
      );
      return c ? [{ ...s, landmark: c.landmark }] : [];
    }),
  }));
}

function openException(ctx: Ctx, id: number) {
  const e = ctx.db.one<{ id: number; kind: string; status: string; payment_id: number | null }>(
    'SELECT id, kind, status, payment_id FROM exceptions WHERE id = ?',
    id,
  );
  if (!e) throw new AppError('not_found', 'That item does not exist.');
  if (e.status !== 'open')
    throw new AppError('conflict', `Someone already dealt with this: it is ${e.status}.`);
  return e;
}

const optionalNote = (note: unknown): string | null =>
  typeof note === 'string' && note.trim() !== '' ? cleanText(note, 3, 200, 'note', 'The note') : null;

/** A person chooses the account for an unidentified payment. The money was already counted; now it is applied. */
export function resolveUnmatched(
  ctx: Ctx,
  actor: Actor,
  exceptionId: number,
  connectionId: number,
  note?: unknown,
): { receiptNumber: number } {
  const staff = requireStaff(actor, OFFICE);
  const text = optionalNote(note);
  return ctx.db.tx(() => {
    const e = openException(ctx, exceptionId);
    if (e.kind !== 'unmatched_account' || e.payment_id === null) {
      throw new AppError('validation', 'This item is not a payment waiting for an account.');
    }
    const c = ctx.db.one<{ id: number }>(
      `SELECT id FROM connections WHERE id = ? AND status = 'active'`,
      connectionId,
    );
    if (!c) throw new AppError('not_found', 'Choose an account that is open.');
    const receiptNumber = allocatePayment(ctx, actor, e.payment_id, connectionId, true);
    ctx.db.run(
      `UPDATE exceptions SET status = 'resolved', decided_by = ?, decided_at = ?, note = ?, connection_id = ? WHERE id = ?`,
      staff.id,
      ctx.clock.now(),
      text,
      connectionId,
      exceptionId,
    );
    audit(ctx, actor, 'exception.resolved', 'exception', exceptionId, {
      connectionId,
      receipt: receiptNumber,
    });
    return { receiptNumber };
  });
}

/** Leaves the money in unidentified receipts on purpose (for example, a payer to be traced), and says why. */
export function parkException(ctx: Ctx, actor: Actor, exceptionId: number, note: unknown): void {
  const staff = requireStaff(actor, OFFICE);
  const text = cleanText(note, 5, 200, 'note', 'The note');
  ctx.db.tx(() => {
    openException(ctx, exceptionId);
    ctx.db.run(
      `UPDATE exceptions SET status = 'parked', decided_by = ?, decided_at = ?, note = ? WHERE id = ?`,
      staff.id,
      ctx.clock.now(),
      text,
      exceptionId,
    );
    audit(ctx, actor, 'exception.parked', 'exception', exceptionId, {});
  });
}

/** Closes an item that holds no money in the books (an unreadable row, a prompt the gateway never confirmed). */
export function dismissException(ctx: Ctx, actor: Actor, exceptionId: number, note: unknown): void {
  const staff = requireStaff(actor, OFFICE);
  const text = cleanText(note, 5, 200, 'note', 'The note');
  ctx.db.tx(() => {
    const e = openException(ctx, exceptionId);
    if (e.kind === 'unmatched_account') {
      throw new AppError(
        'validation',
        'This payment is already counted. Choose an account for it, or park it.',
      );
    }
    ctx.db.run(
      `UPDATE exceptions SET status = 'dismissed', decided_by = ?, decided_at = ?, note = ? WHERE id = ?`,
      staff.id,
      ctx.clock.now(),
      text,
      exceptionId,
    );
    audit(ctx, actor, 'exception.dismissed', 'exception', exceptionId, {});
  });
}

export function listImports(ctx: Ctx, actor: Actor) {
  requireStaff(actor, OFFICE_AND_VIEWER);
  return ctx.db.all(
    `SELECT i.*, u.display_name AS uploaded_by_name FROM imports i JOIN users u ON u.id = i.uploaded_by ORDER BY i.id DESC LIMIT 50`,
  );
}

export function importRows(ctx: Ctx, actor: Actor, importId: number) {
  requireStaff(actor, OFFICE);
  return ctx.db.all('SELECT * FROM import_rows WHERE import_id = ? ORDER BY line_no', importId);
}
