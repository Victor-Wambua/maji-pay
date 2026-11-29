import { parseStatementAmount } from '../shared/money.ts';
import { parseNairobiDateTime } from '../shared/time.ts';
import { parseCsv } from './csv.ts';

/**
 * Reads a paybill statement CSV.
 *
 * The format is modelled on the shape of an M-Pesa organisation-portal statement export. It has NOT been checked
 * against a real export: column names are matched case-insensitively against a list of aliases (see
 * docs/PAYBILL-FORMAT.md) and anything unreadable is reported with its line and a reason, never dropped.
 *
 * Only the minimum is kept from a row: the M-Pesa receipt, the time, the amount, the account text the payer typed
 * and a masked copy of the payer's number. Payer names are never read into the model.
 */
export const LIMITS = { maxBytes: 1_000_000, maxRows: 5_000 } as const;

const ALIASES = {
  receipt: [
    'receipt no.',
    'receipt no',
    'receipt',
    'receipt number',
    'code',
    'transaction code',
    'mpesa receipt',
  ],
  time: ['completion time', 'completed at', 'time', 'date', 'transaction date'],
  amount: ['paid in', 'amount', 'credit'],
  withdrawn: ['withdrawn', 'debit'],
  status: ['transaction status', 'status'],
  account: [
    'a/c no.',
    'a/c no',
    'account',
    'account number',
    'account no',
    'bill ref number',
    'bill reference',
    'ref',
  ],
  phone: ['msisdn', 'phone', 'other party info', 'sender'],
} as const;

type Field = keyof typeof ALIASES;

const LABEL = {
  receipt: 'Receipt No.',
  time: 'Completion Time',
  amount: 'Paid In',
  account: 'A/C No.',
} as const;

export interface StatementRow {
  line: number;
  receipt: string;
  completedAt: number;
  amount: number;
  /** Normalisation is the matcher's job; this is what the payer typed. */
  accountRaw: string;
  payerMasked: string | null;
}

export type RowProblem = { line: number; reason: string; receipt: string | null };

export interface ParsedStatement {
  rows: StatementRow[];
  /** Real money the app cannot hold as whole shillings, or a row it cannot read. A person must look. */
  invalid: RowProblem[];
  /** Rows that are not money in: withdrawals, failed or reversed transactions. */
  skipped: { line: number; reason: string }[];
}

export class StatementError extends Error {}

const RECEIPT = /^[A-Z0-9]{10}$/;

function maskFrom(text: string): string | null {
  const m = /(?:\+?254|0)([17])[\d*]{3,6}(\d{3})(?!\d)/.exec(text.replace(/[\s-]/g, ''));
  return m ? `254${m[1]}****${m[2]}` : null;
}

export function parseStatement(text: string): ParsedStatement {
  if (text.length > LIMITS.maxBytes) {
    throw new StatementError(`The file is larger than ${LIMITS.maxBytes / 1000} KB. Split it by month.`);
  }
  const table = parseCsv(text);
  if (table.length === 0) throw new StatementError('The file is empty.');
  if (table.length - 1 > LIMITS.maxRows) {
    throw new StatementError(`The file has more than ${LIMITS.maxRows} rows. Split it by month.`);
  }

  const header = (table[0] as string[]).map((h) => h.trim().toLowerCase());
  const col = {} as Record<Field, number>;
  for (const field of Object.keys(ALIASES) as Field[]) {
    col[field] = header.findIndex((h) => (ALIASES[field] as readonly string[]).includes(h));
  }
  const missing = (['receipt', 'time', 'amount', 'account'] as const).filter((f) => col[f] < 0);
  if (missing.length > 0) {
    throw new StatementError(
      `The first row must name these columns: ${missing.map((f) => LABEL[f]).join(', ')}. ` +
        `Found: ${header.filter(Boolean).join(', ') || 'nothing readable'}.`,
    );
  }

  const out: ParsedStatement = { rows: [], invalid: [], skipped: [] };
  const cell = (r: string[], f: Field): string => (col[f] < 0 ? '' : (r[col[f]] ?? '').trim());

  for (let i = 1; i < table.length; i++) {
    const r = table[i] as string[];
    const line = i + 1;
    const receipt = cell(r, 'receipt').toUpperCase();
    const status = cell(r, 'status');
    if (status !== '' && !/^completed$/i.test(status)) {
      out.skipped.push({ line, reason: `Status is "${status}", not Completed.` });
      continue;
    }
    const withdrawn = cell(r, 'withdrawn');
    const paidIn = cell(r, 'amount');
    if (paidIn === '' || paidIn === '0' || paidIn === '0.00') {
      out.skipped.push({
        line,
        reason: withdrawn !== '' ? 'Money going out, not a payment.' : 'No amount paid in.',
      });
      continue;
    }
    if (!RECEIPT.test(receipt)) {
      out.invalid.push({
        line,
        receipt: receipt || null,
        reason: 'The receipt number is not 10 letters and digits.',
      });
      continue;
    }
    const amount = parseStatementAmount(paidIn);
    if (amount === 'fraction') {
      out.invalid.push({
        line,
        receipt,
        reason: `${paidIn} has cents. The app records whole shillings only.`,
      });
      continue;
    }
    if (amount === null) {
      out.invalid.push({ line, receipt, reason: `"${paidIn}" is not an amount in whole shillings.` });
      continue;
    }
    const completedAt = parseNairobiDateTime(cell(r, 'time'));
    if (completedAt === null) {
      out.invalid.push({ line, receipt, reason: `"${cell(r, 'time')}" is not a date and time.` });
      continue;
    }
    out.rows.push({
      line,
      receipt,
      completedAt,
      amount,
      accountRaw: cell(r, 'account').slice(0, 40),
      payerMasked: maskFrom(cell(r, 'phone')),
    });
  }
  return out;
}
