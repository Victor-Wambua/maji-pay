import { AppError } from '../../shared/errors.ts';
import { assertKes } from '../../shared/money.ts';
import { audit } from '../audit.ts';
import { OFFICE_AND_VIEWER, requireCustomer, requireStaff, type Actor, type Ctx } from '../context.ts';
import { post } from '../journal.ts';
import { balanceOf, openPeriod } from '../queries.ts';

export interface RecordInput {
  channel: 'prompt' | 'paybill';
  provider: 'gateway_mock' | 'simulator' | 'statement';
  amount: number;
  /** The gateway's payment id. Null for a statement row. */
  externalId: string | null;
  /** The M-Pesa receipt. Unique: it is the same money whether it arrives by prompt or on a statement. */
  mpesaReceipt: string;
  payerMasked: string | null;
  accountRef: string | null;
  /** The account the money is for. Null parks it in unidentified receipts until a person chooses. */
  connectionId: number | null;
  requestId: number | null;
  importId: number | null;
  receivedAt: number;
  note?: string | null;
}

export interface Recorded {
  paymentId: number;
  receiptNumber: number | null;
  /** True when this money was already on the books: nothing was written. */
  replay: boolean;
}

function replayOf(ctx: Ctx, paymentId: number): Recorded {
  const receipt = ctx.db.one<{ number: number }>(
    'SELECT number FROM receipts WHERE payment_id = ?',
    paymentId,
  );
  return { paymentId, receiptNumber: receipt?.number ?? null, replay: true };
}

/**
 * Puts money on the books, once. Idempotent by gateway payment id and by M-Pesa receipt: recording the same money again
 * (a replayed answer, a reload, two tabs, a prompt that also appears on the statement) returns what is already there
 * and writes nothing. The money is booked in the month that is open now, whenever the prompt was started.
 */
export function recordPayment(ctx: Ctx, actor: Actor, input: RecordInput): Recorded {
  assertKes(input.amount, 'amount');
  return ctx.db.tx(() => {
    const already = ctx.db.one<{ id: number }>(
      `SELECT id FROM payments WHERE mpesa_receipt = ? OR (external_id IS NOT NULL AND external_id = ?)`,
      input.mpesaReceipt,
      input.externalId,
    );
    if (already) return replayOf(ctx, already.id);
    const period = openPeriod(ctx);
    const { lastId: paymentId } = ctx.db.run(
      `INSERT INTO payments (channel, provider, amount, external_id, mpesa_receipt, payer_masked, account_ref, connection_id,
                             request_id, import_id, period, note, received_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.channel,
      input.provider,
      input.amount,
      input.externalId,
      input.mpesaReceipt,
      input.payerMasked,
      input.accountRef,
      input.connectionId,
      input.requestId,
      input.importId,
      period,
      input.note ?? null,
      input.receivedAt,
      ctx.clock.now(),
    );
    audit(ctx, actor, 'payment.recorded', 'payment', paymentId, {
      amount: input.amount,
      channel: input.channel,
      provider: input.provider,
      receipt: input.mpesaReceipt,
      period,
    });
    if (input.connectionId === null) {
      post(
        ctx,
        actor,
        {
          kind: 'payment_unidentified',
          refType: 'payment',
          refId: paymentId,
          memo: `Receipt ${input.mpesaReceipt} held until an account is chosen`,
        },
        [
          { account: '1000', debit: input.amount },
          { account: '2100', credit: input.amount },
        ],
      );
      return { paymentId, receiptNumber: null, replay: false };
    }
    const receiptNumber = allocatePayment(ctx, actor, paymentId, input.connectionId, false);
    return { paymentId, receiptNumber, replay: false };
  });
}

/**
 * Applies a payment to an account: the allocation (one row, equal to the payment, so allocations always sum to the
 * payments they cover), the journal entry and the numbered receipt. `fromSuspense` is true when the money was parked
 * as unidentified and a person has now chosen the account.
 */
export function allocatePayment(
  ctx: Ctx,
  actor: Actor,
  paymentId: number,
  connectionId: number,
  fromSuspense: boolean,
): number {
  const p = ctx.db.one<{
    id: number;
    amount: number;
    period: string;
    connection_id: number | null;
    request_id: number | null;
  }>('SELECT id, amount, period, connection_id, request_id FROM payments WHERE id = ?', paymentId);
  if (!p) throw new AppError('not_found', 'That payment does not exist.');
  if (ctx.db.one('SELECT 1 FROM allocations WHERE payment_id = ?', paymentId)) {
    throw new AppError('conflict', 'That payment has already been applied to an account.');
  }
  const before = balanceOf(ctx, connectionId).balance;
  ctx.db.run(
    'INSERT INTO allocations (payment_id, connection_id, amount, created_at) VALUES (?, ?, ?, ?)',
    paymentId,
    connectionId,
    p.amount,
    ctx.clock.now(),
  );
  post(
    ctx,
    actor,
    {
      kind: fromSuspense ? 'payment_identified' : 'payment',
      refType: 'payment',
      refId: paymentId,
      memo: fromSuspense ? 'Unidentified receipt applied to an account' : 'Payment applied to an account',
    },
    [
      fromSuspense ? { account: '2100', debit: p.amount } : { account: '1000', debit: p.amount },
      { account: '1100', credit: p.amount },
    ],
  );
  const number = ctx.db.one<{ n: number }>('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM receipts')?.n ?? 1;
  // The snapshot holds ids and amounts only; names are read live, so erasing a customer later needs no edit to a frozen row.
  const startedIn = p.request_id
    ? ctx.db.one<{ created_at: number }>('SELECT created_at FROM payment_requests WHERE id = ?', p.request_id)
    : undefined;
  ctx.db.run(
    'INSERT INTO receipts (number, payment_id, issued_at, snapshot) VALUES (?, ?, ?, ?)',
    number,
    paymentId,
    ctx.clock.now(),
    JSON.stringify({
      connectionId,
      amount: p.amount,
      balanceBefore: before,
      balanceAfter: before - p.amount,
      period: p.period,
      promptStartedAt: startedIn?.created_at ?? null,
    }),
  );
  audit(ctx, actor, 'payment.allocated', 'payment', paymentId, {
    receipt: number,
    connectionId,
    amount: p.amount,
  });
  return number;
}

export interface ReceiptView {
  number: number;
  issuedAt: number;
  amount: number;
  mpesaReceipt: string;
  channel: 'prompt' | 'paybill';
  provider: string;
  accountNo: string;
  customerName: string;
  period: string;
  balanceAfter: number;
  balanceBefore: number;
  note: string | null;
  scheme: string;
}

/** A receipt, for staff, or for the customer it belongs to (nobody else's). */
export function receiptView(ctx: Ctx, actor: Actor, number: number): ReceiptView {
  const r = ctx.db.one<{ id: number; payment_id: number; issued_at: number; snapshot: string }>(
    'SELECT id, payment_id, issued_at, snapshot FROM receipts WHERE number = ?',
    number,
  );
  if (!r) throw new AppError('not_found', 'There is no such receipt.');
  const snap = JSON.parse(r.snapshot) as {
    connectionId: number;
    balanceAfter: number;
    balanceBefore: number;
    period: string;
  };
  if (actor.kind === 'customer') {
    if (requireCustomer(actor).id !== snap.connectionId)
      throw new AppError('not_found', 'There is no such receipt.');
  } else requireStaff(actor, OFFICE_AND_VIEWER);
  const p = ctx.db.one<{
    amount: number;
    mpesa_receipt: string;
    channel: 'prompt' | 'paybill';
    provider: string;
    note: string | null;
  }>('SELECT amount, mpesa_receipt, channel, provider, note FROM payments WHERE id = ?', r.payment_id) as {
    amount: number;
    mpesa_receipt: string;
    channel: 'prompt' | 'paybill';
    provider: string;
    note: string | null;
  };
  const c = ctx.db.one<{ account_no: string; name: string }>(
    'SELECT c.account_no, cu.name FROM connections c JOIN customers cu ON cu.id = c.customer_id WHERE c.id = ?',
    snap.connectionId,
  ) as { account_no: string; name: string };
  const staffRole = actor.kind === 'staff' ? actor.role : 'customer';
  return {
    number,
    issuedAt: r.issued_at,
    amount: p.amount,
    mpesaReceipt: p.mpesa_receipt,
    channel: p.channel,
    provider: p.provider,
    accountNo: c.account_no,
    customerName: staffRole === 'viewer' ? '' : c.name,
    period: snap.period,
    balanceAfter: snap.balanceAfter,
    balanceBefore: snap.balanceBefore,
    note: p.note,
    scheme: ctx.db.one<{ name: string }>('SELECT name FROM scheme WHERE id = 1')?.name ?? '',
  };
}

export function listPayments(ctx: Ctx, actor: Actor, period?: string) {
  requireStaff(actor, ['treasurer', 'manager']);
  return ctx.db.all<{
    id: number;
    channel: string;
    provider: string;
    amount: number;
    mpesa_receipt: string;
    period: string;
    received_at: number;
    account_no: string | null;
    receipt_no: number | null;
    note: string | null;
  }>(
    `SELECT p.id, p.channel, p.provider, p.amount, p.mpesa_receipt, p.period, p.received_at, p.note,
            c.account_no, r.number AS receipt_no
     FROM payments p LEFT JOIN connections c ON c.id = p.connection_id LEFT JOIN receipts r ON r.payment_id = p.id
     ${period ? 'WHERE p.period = ?' : ''} ORDER BY p.received_at DESC, p.id DESC LIMIT 200`,
    ...(period ? [period] : []),
  );
}
