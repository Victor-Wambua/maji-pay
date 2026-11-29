import { ageBalance, type Ageing, type Charged } from '../../domain/ageing.ts';
import { formatPeriod, nairobiDate } from '../../shared/time.ts';
import type { Ctx } from '../context.ts';
import { balanceOf, today } from '../queries.ts';

/**
 * Charges and credits of one account in the shape the ageing function wants. A bill is due on its due date; an
 * approved charge (a reconnection fee, a correction) is due the day it was approved. Everything paid or credited is
 * applied to the oldest charge first.
 */
export function accountAgeing(ctx: Ctx, connectionId: number, asOf: string = today(ctx)): Ageing {
  const charges: Charged[] = [
    ...ctx.db
      .all<{ id: number; due_date: string; total: number }>(
        'SELECT id, due_date, total FROM bills WHERE connection_id = ? AND total > 0',
        connectionId,
      )
      .map((b) => ({ id: `b${String(b.id).padStart(8, '0')}`, dueOn: b.due_date, amount: b.total })),
    ...ctx.db
      .all<{ id: number; decided_at: number; amount: number }>(
        `SELECT id, decided_at, amount FROM adjustments WHERE connection_id = ? AND status = 'approved' AND direction = 'charge'`,
        connectionId,
      )
      .map((a) => ({
        id: `a${String(a.id).padStart(8, '0')}`,
        dueOn: nairobiDate(a.decided_at),
        amount: a.amount,
      })),
  ];
  const b = balanceOf(ctx, connectionId);
  return ageBalance(charges, b.credits + b.paid, asOf);
}

export interface StatementEntry {
  at: number;
  kind: 'bill' | 'payment' | 'credit' | 'charge';
  ref: string;
  description: string;
  /** Adds to what the customer owes. */
  debit: number;
  /** Reduces what the customer owes. */
  credit: number;
  balance: number;
  /** Set on a bill entry so a screen can link to it. */
  billId: number | null;
  receiptNumber: number | null;
}

/** One account's history, oldest first, with the running balance. The last balance is the account balance. */
export function statementEntries(ctx: Ctx, connectionId: number): StatementEntry[] {
  type Raw = Omit<StatementEntry, 'balance'> & { order: number };
  const raw: Raw[] = [];
  for (const b of ctx.db.all<{
    id: number;
    period: string;
    total: number;
    created_at: number;
    estimated: number;
  }>('SELECT id, period, total, created_at, estimated FROM bills WHERE connection_id = ?', connectionId)) {
    raw.push({
      at: b.created_at,
      order: 1,
      kind: 'bill',
      ref: `Bill ${b.period}`,
      description: `Water for ${formatPeriod(b.period)}${b.estimated ? ' (estimated)' : ''}`,
      debit: b.total,
      credit: 0,
      billId: b.id,
      receiptNumber: null,
    });
  }
  for (const a of ctx.db.all<{
    id: number;
    direction: 'credit' | 'charge';
    kind: string;
    amount: number;
    reason: string;
    decided_at: number;
  }>(
    `SELECT id, direction, kind, amount, reason, decided_at FROM adjustments WHERE connection_id = ? AND status = 'approved'`,
    connectionId,
  )) {
    raw.push({
      at: a.decided_at,
      order: 2,
      kind: a.direction,
      ref: `Adjustment ${a.id}`,
      description: a.kind === 'reconnection_fee' ? 'Reconnection fee' : a.reason,
      debit: a.direction === 'charge' ? a.amount : 0,
      credit: a.direction === 'credit' ? a.amount : 0,
      billId: null,
      receiptNumber: null,
    });
  }
  for (const p of ctx.db.all<{
    received_at: number;
    amount: number;
    mpesa_receipt: string;
    number: number;
    provider: string;
  }>(
    `SELECT p.received_at, p.amount, p.mpesa_receipt, r.number, p.provider FROM allocations a
     JOIN payments p ON p.id = a.payment_id JOIN receipts r ON r.payment_id = p.id WHERE a.connection_id = ?`,
    connectionId,
  )) {
    raw.push({
      at: p.received_at,
      order: 3,
      kind: 'payment',
      ref: p.mpesa_receipt,
      description: 'Payment received',
      debit: 0,
      credit: p.amount,
      billId: null,
      receiptNumber: p.number,
    });
  }
  raw.sort((x, y) => x.at - y.at || x.order - y.order);
  let balance = 0;
  return raw.map(({ order: _order, ...e }) => {
    balance += e.debit - e.credit;
    return { ...e, balance };
  });
}
