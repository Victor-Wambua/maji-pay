import { AppError } from '../../shared/errors.ts';
import { assertKes, formatKes, maskPhone, normalisePhone } from '../../shared/money.ts';
import { audit } from '../audit.ts';
import { requireCustomer, SYSTEM, type Actor, type Ctx } from '../context.ts';
import { newReference, newToken } from '../crypto.ts';
import { GatewayError, type GatewayMode, type GatewayPayment } from '../gateway/types.ts';
import { balanceOf, cleanText, isDisconnected, requireConnection } from '../queries.ts';
import { accountAgeing, statementEntries } from './accounts.ts';
import { allocatePayment, recordPayment } from './payments.ts';

export interface CustomerOverview {
  account: { accountNo: string; name: string; landmark: string; disconnected: boolean; zone: string };
  balance: number;
  /** In credit by this much (the balance is negative). */
  credit: number;
  overdue: number;
  buckets: { notDue: number; d1to30: number; d31to60: number; d61to90: number; over90: number };
  bills: {
    id: number;
    period: string;
    total: number;
    dueDate: string;
    remaining: number;
    estimated: boolean;
    useM3: number;
    disputed: boolean;
  }[];
  payments: { receiptNumber: number; amount: number; at: number }[];
  /** While disconnected: what must be cleared before a person can reconnect the supply. */
  toReconnect: number;
  openFaults: number;
}

/** Only the customer's own account, and only what a customer should see: first name, plot, bills, balance, receipts. */
export function customerOverview(ctx: Ctx, actor: Actor): CustomerOverview {
  const me = requireCustomer(actor);
  const c = requireConnection(ctx, me.id);
  const b = balanceOf(ctx, me.id);
  const ageing = accountAgeing(ctx, me.id);
  const disconnected = isDisconnected(ctx, me.id);
  const disputed = new Set(
    ctx.db
      .all<{ bill_id: number }>(
        `SELECT bill_id FROM disputes WHERE connection_id = ? AND status = 'open'`,
        me.id,
      )
      .map((d) => d.bill_id),
  );
  const remaining = new Map(ageing.items.map((i) => [i.id, i.remaining]));
  return {
    account: {
      accountNo: c.account_no,
      name: me.name,
      landmark: c.landmark,
      disconnected,
      zone:
        ctx.db.one<{ name: string }>(
          'SELECT z.name FROM routes r JOIN zones z ON z.id = r.zone_id WHERE r.id = ?',
          c.route_id,
        )?.name ?? '',
    },
    balance: b.balance,
    credit: Math.max(0, -b.balance),
    overdue: ageing.buckets.d1to30 + ageing.buckets.d31to60 + ageing.buckets.d61to90 + ageing.buckets.over90,
    buckets: ageing.buckets,
    bills: ctx.db
      .all<{
        id: number;
        period: string;
        total: number;
        due_date: string;
        estimated: number;
        use_m3: number;
      }>(
        'SELECT id, period, total, due_date, estimated, use_m3 FROM bills WHERE connection_id = ? ORDER BY period DESC LIMIT 6',
        me.id,
      )
      .map((x) => ({
        id: x.id,
        period: x.period,
        total: x.total,
        dueDate: x.due_date,
        remaining: remaining.get(`b${String(x.id).padStart(8, '0')}`) ?? 0,
        estimated: x.estimated === 1,
        useM3: x.use_m3,
        disputed: disputed.has(x.id),
      })),
    payments: statementEntries(ctx, me.id)
      .filter((e) => e.kind === 'payment' && e.receiptNumber !== null)
      .slice(-5)
      .reverse()
      .map((e) => ({ receiptNumber: e.receiptNumber as number, amount: e.credit, at: e.at })),
    toReconnect: disconnected ? Math.max(0, b.balance) : 0,
    openFaults:
      ctx.db.one<{ n: number }>(
        `SELECT COUNT(*) AS n FROM faults WHERE connection_id = ? AND status = 'open'`,
        me.id,
      )?.n ?? 0,
  };
}

export function customerStatement(ctx: Ctx, actor: Actor) {
  const me = requireCustomer(actor);
  return statementEntries(ctx, me.id);
}

export type RequestState =
  | 'created'
  | 'sending'
  | 'awaiting'
  | 'recorded'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'needs_review'
  | 'mismatch'
  | 'test_succeeded';

export interface RequestView {
  id: string;
  state: RequestState;
  provider: GatewayMode;
  amount: number;
  charge: number;
  isTest: boolean;
  phoneMasked: string;
  resultText: string | null;
  receiptNumber: number | null;
  testReceiptNumber: number | null;
  createdAt: number;
  /** The gateway could not be reached: nothing is known to have been sent, and trying again is safe. */
  needsRetry: boolean;
  /** True while a person (not this app) must look at it. */
  inReview: boolean;
}

interface RequestRow {
  id: number;
  public_id: string;
  connection_id: number;
  provider: GatewayMode;
  amount: number;
  charge: number;
  is_test: number;
  phone_masked: string;
  create_key: string;
  gateway_key: string;
  gateway_payment_id: string | null;
  state: RequestState;
  result_text: string | null;
  mpesa_receipt: string | null;
  payment_id: number | null;
  created_at: number;
  updated_at: number;
  last_polled_at: number;
  retry_after_until: number;
}

/** States that no longer change on their own. `timed_out` is watched a while longer for a late success. */
const FINAL: RequestState[] = [
  'recorded',
  'failed',
  'cancelled',
  'needs_review',
  'mismatch',
  'test_succeeded',
];

function view(ctx: Ctx, r: RequestRow): RequestView {
  const receipt = r.payment_id
    ? ctx.db.one<{ number: number }>('SELECT number FROM receipts WHERE payment_id = ?', r.payment_id)
    : undefined;
  const test = r.is_test
    ? ctx.db.one<{ number: number }>('SELECT number FROM sandbox_receipts WHERE request_id = ?', r.id)
    : undefined;
  return {
    id: r.public_id,
    state: r.state,
    provider: r.provider,
    amount: r.amount,
    charge: r.charge,
    isTest: r.is_test === 1,
    phoneMasked: r.phone_masked,
    resultText: r.result_text,
    receiptNumber: receipt?.number ?? null,
    testReceiptNumber: test?.number ?? null,
    createdAt: r.created_at,
    needsRetry: r.state === 'sending' && r.gateway_payment_id === null,
    inReview: r.state === 'needs_review' || r.state === 'mismatch',
  };
}

const requestRow = (ctx: Ctx, publicId: string, connectionId: number): RequestRow => {
  const r = ctx.db.one<RequestRow>(
    'SELECT * FROM payment_requests WHERE public_id = ? AND connection_id = ?',
    publicId,
    connectionId,
  );
  if (!r) throw new AppError('not_found', 'We could not find that payment.');
  return r;
};

const reload = (ctx: Ctx, id: number): RequestRow =>
  ctx.db.one<RequestRow>('SELECT * FROM payment_requests WHERE id = ?', id) as RequestRow;

export interface StartInput {
  amount: unknown;
  phone: unknown;
  provider: unknown;
  scenario?: unknown;
  createKey: unknown;
  /** Required for the sandbox, and asked again every time: it is never remembered. */
  acknowledgedSandbox?: unknown;
}

const PROVIDERS: GatewayMode[] = ['gateway_mock', 'gateway_sandbox', 'simulator'];

/**
 * Starts a prompt for a customer. The request and its idempotency keys are written down BEFORE the gateway is called,
 * so a reload or a retry after a dropped connection finds the same request and the gateway replays the same payment
 * instead of sending a second prompt. Nothing is recorded as money here: that waits for the gateway to say
 * `succeeded`. The reference sent to the gateway is the account number (short, no name).
 */
export async function startPayment(ctx: Ctx, actor: Actor, input: StartInput): Promise<RequestView> {
  const me = requireCustomer(actor);
  const key = typeof input.createKey === 'string' ? input.createKey : '';
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) {
    throw new AppError('validation', 'The request is missing its safety key. Reload the page and try again.');
  }
  const prior = ctx.db.one<RequestRow>('SELECT * FROM payment_requests WHERE create_key = ?', key);
  if (prior) {
    if (prior.connection_id !== me.id) throw new AppError('conflict', 'That request key is already in use.');
    return view(ctx, prior);
  }

  const provider = input.provider as GatewayMode;
  if (!PROVIDERS.includes(provider))
    throw new AppError('validation', 'Choose how to pay.', { field: 'provider' });
  const phone = typeof input.phone === 'string' ? normalisePhone(input.phone) : null;
  if (!phone) {
    throw new AppError('validation', 'Enter your own Kenyan mobile number, for example 0712 000 111.', {
      field: 'phone',
    });
  }
  const isTest = provider === 'gateway_sandbox';
  if (isTest && input.acknowledgedSandbox !== true) {
    throw new AppError(
      'validation',
      'Confirm that you understand this sends a real prompt to the number you entered.',
      {
        field: 'acknowledge',
      },
    );
  }
  const amount = isTest ? ctx.cfg.sandboxCharge : assertKes(input.amount, 'amount');

  // The gateway's own limit is checked first, so a refusal does not leave a half-made request behind.
  const gateway = ctx.gateways[provider];
  if (!isTest) {
    try {
      const cap = (await gateway.config()).limits.publishable_key_max_amount;
      if (amount > cap) {
        throw new AppError(
          'validation',
          `This gateway takes up to ${formatKes(cap)} for one prompt. Pay ${formatKes(cap)} or less now and the rest in another payment, or use the offline simulator.`,
          { field: 'amount' },
        );
      }
    } catch (err) {
      if (err instanceof GatewayError) {
        throw new AppError(
          'gateway_unreachable',
          'We could not reach the payment gateway. Nothing was sent. Try again, or use the offline simulator.',
        );
      }
      throw err;
    }
  }

  const publicId = newReference();
  const now = ctx.clock.now();
  const row = ctx.db.tx(() => {
    const dup = ctx.db.one<RequestRow>('SELECT * FROM payment_requests WHERE create_key = ?', key);
    if (dup) return dup;
    const id = ctx.db.run(
      `INSERT INTO payment_requests (public_id, connection_id, provider, amount, charge, is_test, phone_masked, create_key, gateway_key, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?)`,
      publicId,
      me.id,
      provider,
      amount,
      amount,
      isTest ? 1 : 0,
      maskPhone(phone),
      key,
      `maji-${publicId}-${newToken().slice(0, 10)}`,
      now,
      now,
    ).lastId;
    audit(ctx, actor, 'payment.requested', 'payment_request', id, { amount, provider });
    return reload(ctx, id);
  });
  return send(ctx, actor, row, phone, typeof input.scenario === 'string' ? input.scenario : undefined);
}

async function send(
  ctx: Ctx,
  actor: Actor,
  row: RequestRow,
  phone: string,
  scenario?: string,
): Promise<RequestView> {
  const account = requireConnection(ctx, row.connection_id).account_no;
  try {
    const { payment } = await ctx.gateways[row.provider].createPayment(
      {
        amount: row.charge,
        phone,
        reference: account,
        description: 'Water bill',
        ...(scenario && row.provider !== 'gateway_sandbox' ? { scenario } : {}),
      },
      row.gateway_key,
    );
    ctx.db.run(
      'UPDATE payment_requests SET gateway_payment_id = ?, state = ?, updated_at = ? WHERE id = ?',
      payment.id,
      'awaiting',
      ctx.clock.now(),
      row.id,
    );
    return apply(ctx, actor, reload(ctx, row.id), payment);
  } catch (err) {
    if (!(err instanceof GatewayError)) throw err;
    if (err.kind === 'unreachable' || err.kind === 'server') {
      // Unknown whether the gateway got it. The request stays 'sending' with its key; retrying replays safely.
      return view(ctx, reload(ctx, row.id));
    }
    if (err.kind === 'rate_limited') {
      ctx.db.run(
        'UPDATE payment_requests SET retry_after_until = ? WHERE id = ?',
        ctx.clock.now() + (err.retryAfterSec ?? 30) * 1000,
        row.id,
      );
      return view(ctx, reload(ctx, row.id));
    }
    ctx.db.run(
      'UPDATE payment_requests SET state = ?, result_text = ?, updated_at = ? WHERE id = ?',
      'failed',
      safeText(err),
      ctx.clock.now(),
      row.id,
    );
    return view(ctx, reload(ctx, row.id));
  }
}

const safeText = (err: GatewayError): string => {
  switch (err.kind) {
    case 'phone_not_approved':
      return 'This gateway only sends prompts to numbers its owner has approved.';
    case 'over_cap':
      return "The amount is above this gateway's limit.";
    case 'reference_pending':
      return 'A prompt for this account is already waiting. Approve it on your phone, or wait for it to expire.';
    default:
      return 'The gateway did not accept this payment. Nothing was charged.';
  }
};

/**
 * Asks the gateway where a payment stands and moves the request on. Called by the page every second or two; it will
 * not ask the gateway more often than the configured gap, and it honours Retry-After. A request that never reached the
 * gateway is re-sent with the same key. A request given up as timed out is still checked for a day: a success that
 * arrives that late is never applied automatically, it goes to a person. `payment.status` is the only truth.
 */
export async function refreshRequest(
  ctx: Ctx,
  actor: Actor,
  publicId: string,
  retryPhone?: string,
): Promise<RequestView> {
  const me = requireCustomer(actor);
  const row = requestRow(ctx, publicId, me.id);
  if (FINAL.includes(row.state)) return view(ctx, row);
  const now = ctx.clock.now();
  if (
    row.state === 'timed_out' &&
    (row.gateway_payment_id === null || now - row.created_at > ctx.cfg.lateWatchMs)
  ) {
    return view(ctx, row);
  }
  if (row.state === 'sending' && row.gateway_payment_id === null) {
    const phone = retryPhone ? normalisePhone(retryPhone) : null;
    if (!phone) return view(ctx, row);
    if (row.retry_after_until > now) return view(ctx, row);
    if (now - row.created_at > ctx.cfg.requestWindowMs) {
      ctx.db.run(
        `UPDATE payment_requests SET state = 'timed_out', result_text = ?, updated_at = ? WHERE id = ?`,
        'The gateway could not be reached in time. Nothing was charged.',
        now,
        row.id,
      );
      return view(ctx, reload(ctx, row.id));
    }
    return send(ctx, actor, row, phone);
  }
  if (row.gateway_payment_id === null) return view(ctx, row);
  if (row.retry_after_until > now || now - row.last_polled_at < ctx.cfg.pollMinGapMs) return view(ctx, row);
  ctx.db.run('UPDATE payment_requests SET last_polled_at = ? WHERE id = ?', now, row.id);
  try {
    const payment = await ctx.gateways[row.provider].getPayment(row.gateway_payment_id);
    return apply(ctx, actor, reload(ctx, row.id), payment);
  } catch (err) {
    if (!(err instanceof GatewayError)) throw err;
    if (err.kind === 'rate_limited') {
      ctx.db.run(
        'UPDATE payment_requests SET retry_after_until = ? WHERE id = ?',
        now + (err.retryAfterSec ?? 30) * 1000,
        row.id,
      );
    }
    if (row.state !== 'timed_out' && now - row.created_at > ctx.cfg.requestWindowMs) {
      ctx.db.run(
        `UPDATE payment_requests SET state = 'timed_out', result_text = ?, updated_at = ? WHERE id = ?`,
        'No answer was received. If money left your phone, contact the water office with the M-Pesa message.',
        now,
        row.id,
      );
    }
    return view(ctx, reload(ctx, row.id));
  }
}

function apply(ctx: Ctx, actor: Actor, row: RequestRow, payment: GatewayPayment): RequestView {
  const now = ctx.clock.now();
  const late = row.state === 'timed_out';
  switch (payment.status) {
    case 'pending':
      return view(ctx, row);
    case 'succeeded':
      // A success after the request was given up on is not applied automatically: a person decides.
      if (late)
        return sendToPerson(
          ctx,
          row,
          'late_success',
          payment,
          `The gateway reported success after this prompt had timed out.`,
        );
      return settle(ctx, actor, row, payment);
    case 'needs_review':
      return sendToPerson(
        ctx,
        row,
        payment.flags.includes('late_success') ? 'late_success' : 'gateway_review',
        payment,
        `The gateway marked this prompt "needs review" (${payment.flags.join(', ') || 'no flag'}).`,
      );
    default: {
      if (late) return view(ctx, row);
      const state: RequestState =
        payment.status === 'failed' ? 'failed' : payment.status === 'cancelled' ? 'cancelled' : 'timed_out';
      ctx.db.run(
        'UPDATE payment_requests SET state = ?, result_text = ?, updated_at = ? WHERE id = ?',
        state,
        payment.result_desc ?? null,
        now,
        row.id,
      );
      return view(ctx, reload(ctx, row.id));
    }
  }
}

function sendToPerson(
  ctx: Ctx,
  row: RequestRow,
  kind: 'gateway_review' | 'gateway_mismatch' | 'late_success',
  payment: GatewayPayment,
  why: string,
): RequestView {
  ctx.db.tx(() => {
    ctx.db.run(
      `UPDATE payment_requests SET state = 'needs_review', result_text = ?, mpesa_receipt = ?, updated_at = ? WHERE id = ?`,
      'The gateway could not confirm this payment on its own. The water office will check it.',
      payment.mpesa_receipt ?? null,
      ctx.clock.now(),
      row.id,
    );
    raiseException(
      ctx,
      row,
      kind,
      `${why} It is not recorded as money received. Check the paybill statement for the M-Pesa receipt${payment.mpesa_receipt ? ` ${payment.mpesa_receipt}` : ''}; if it is there, importing the statement records it.`,
      payment.mpesa_receipt ?? null,
    );
  });
  return view(ctx, reload(ctx, row.id));
}

function raiseException(
  ctx: Ctx,
  row: RequestRow,
  kind: 'gateway_review' | 'gateway_mismatch' | 'late_success',
  detail: string,
  receipt: string | null,
): void {
  if (ctx.db.one(`SELECT 1 FROM exceptions WHERE request_id = ? AND kind = ?`, row.id, kind)) return;
  ctx.db.run(
    `INSERT INTO exceptions (kind, request_id, receipt, amount, account_raw, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    kind,
    row.id,
    receipt,
    row.charge,
    requireConnection(ctx, row.connection_id).account_no,
    detail,
    ctx.clock.now(),
  );
}

/**
 * The gateway says the payment succeeded. Before it counts as money received, what it says must match what was
 * asked: the amount, the reference (the account number), the currency, and an M-Pesa receipt must exist. Any
 * difference is a person's problem, not a payment.
 */
function settle(ctx: Ctx, actor: Actor, row: RequestRow, payment: GatewayPayment): RequestView {
  const now = ctx.clock.now();
  const account = requireConnection(ctx, row.connection_id).account_no;
  const problems: string[] = [];
  if (payment.amount !== row.charge) problems.push(`amount ${payment.amount} (asked for ${row.charge})`);
  if (payment.reference !== account) problems.push('reference');
  if (payment.currency !== 'KES') problems.push('currency');
  if (!payment.mpesa_receipt) problems.push('no M-Pesa receipt');
  if (problems.length > 0) {
    ctx.db.tx(() => {
      ctx.db.run(
        `UPDATE payment_requests SET state = 'mismatch', result_text = ?, updated_at = ? WHERE id = ?`,
        'The gateway answer did not match the request. The water office will check it.',
        now,
        row.id,
      );
      raiseException(
        ctx,
        row,
        'gateway_mismatch',
        `The gateway said succeeded, but its answer differs from the request: ${problems.join(', ')}. Nothing was recorded.`,
        payment.mpesa_receipt ?? null,
      );
    });
    return view(ctx, reload(ctx, row.id));
  }
  const receipt = payment.mpesa_receipt as string;

  if (row.is_test) {
    ctx.db.tx(() => {
      const next =
        ctx.db.one<{ n: number }>('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM sandbox_receipts')?.n ?? 1;
      if (!ctx.db.one('SELECT 1 FROM sandbox_receipts WHERE request_id = ?', row.id)) {
        ctx.db.run(
          'INSERT INTO sandbox_receipts (number, request_id, mpesa_receipt, amount, created_at) VALUES (?, ?, ?, 1, ?)',
          next,
          row.id,
          receipt,
          now,
        );
      }
      ctx.db.run(
        `UPDATE payment_requests SET state = 'test_succeeded', mpesa_receipt = ?, result_text = ?, updated_at = ? WHERE id = ?`,
        receipt,
        'Sandbox test succeeded. Nothing was applied to any balance.',
        now,
        row.id,
      );
      audit(ctx, actor, 'payment.sandbox_test', 'payment_request', row.id, {});
    });
    return view(ctx, reload(ctx, row.id));
  }

  ctx.db.tx(() => {
    const rec = recordPayment(ctx, SYSTEM, {
      channel: 'prompt',
      provider: row.provider === 'simulator' ? 'simulator' : 'gateway_mock',
      amount: row.charge,
      externalId: payment.id,
      mpesaReceipt: receipt,
      payerMasked: payment.phone_masked,
      accountRef: account,
      connectionId: row.connection_id,
      requestId: row.id,
      importId: null,
      receivedAt: now,
      note: null,
    });
    let receiptNumber = rec.receiptNumber;
    if (rec.replay && rec.receiptNumber === null) {
      // The same money arrived first on a statement, where its account text matched no account, so it was parked as
      // unidentified. This request knows whose it was: apply it now.
      receiptNumber = allocatePayment(ctx, SYSTEM, rec.paymentId, row.connection_id, true);
      ctx.db.run(
        `UPDATE exceptions SET status = 'resolved', decided_at = ?, note = ? WHERE payment_id = ? AND status = 'open'`,
        now,
        `Matched by prompt request ${row.public_id}`,
        rec.paymentId,
      );
    }
    ctx.db.run(
      `UPDATE payment_requests SET state = 'recorded', mpesa_receipt = ?, payment_id = ?, result_text = ?, updated_at = ? WHERE id = ?`,
      receipt,
      rec.paymentId,
      'Payment received.',
      now,
      row.id,
    );
    audit(ctx, actor, 'payment.confirmed', 'payment_request', row.id, {
      receipt: receiptNumber,
      replay: rec.replay,
    });
  });
  return view(ctx, reload(ctx, row.id));
}

export function getRequest(ctx: Ctx, actor: Actor, publicId: string): RequestView {
  const me = requireCustomer(actor);
  return view(ctx, requestRow(ctx, publicId, me.id));
}

/** The customer's recent requests, newest first, so a reload can find a payment that was in flight. */
export function recentRequests(ctx: Ctx, actor: Actor): RequestView[] {
  const me = requireCustomer(actor);
  return ctx.db
    .all<RequestRow>('SELECT * FROM payment_requests WHERE connection_id = ? ORDER BY id DESC LIMIT 5', me.id)
    .map((r) => view(ctx, r));
}

// ---- faults and disputes raised by the customer -------------------------------------------------------------------

export const FAULT_KINDS = [
  'leak',
  'burst',
  'no_water',
  'meter_fault',
  'illegal_connection',
  'other',
] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];

export function reportFaultAsCustomer(
  ctx: Ctx,
  actor: Actor,
  input: { kind: unknown; description: unknown },
): { id: number } {
  const me = requireCustomer(actor);
  if (!FAULT_KINDS.includes(input.kind as FaultKind)) {
    throw new AppError('validation', 'Choose what kind of problem it is.', { field: 'kind' });
  }
  const description = cleanText(input.description, 3, 300, 'description', 'The description');
  return ctx.db.tx(() => {
    // A cap per account per day, so one tap on repeat cannot fill the water office's list.
    const recent = ctx.db.one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM faults WHERE connection_id = ? AND reported_at > ?',
      me.id,
      ctx.clock.now() - 86_400_000,
    )?.n;
    if ((recent ?? 0) >= 5) {
      throw new AppError(
        'rate_limited',
        'You have reported several problems today. The water office has them. Please wait before sending more.',
        {
          retryAfterSec: 3600,
        },
      );
    }
    const c = requireConnection(ctx, me.id);
    const zone = ctx.db.one<{ zone_id: number }>('SELECT zone_id FROM routes WHERE id = ?', c.route_id);
    const id = ctx.db.run(
      `INSERT INTO faults (kind, zone_id, connection_id, description, reported_by, reported_at) VALUES (?, ?, ?, ?, 'customer', ?)`,
      input.kind as string,
      zone?.zone_id ?? null,
      me.id,
      description,
      ctx.clock.now(),
    ).lastId;
    audit(ctx, actor, 'fault.reported', 'fault', id, { kind: input.kind });
    return { id };
  });
}

export function openDisputeAsCustomer(
  ctx: Ctx,
  actor: Actor,
  input: { billId: unknown; note: unknown },
): { id: number } {
  const me = requireCustomer(actor);
  const note = cleanText(input.note, 5, 300, 'note', 'The note');
  if (typeof input.billId !== 'number' || !Number.isSafeInteger(input.billId)) {
    throw new AppError('validation', 'Choose a bill.', { field: 'billId' });
  }
  const billId = input.billId;
  return ctx.db.tx(() => {
    const bill = ctx.db.one<{ id: number }>(
      'SELECT id FROM bills WHERE id = ? AND connection_id = ?',
      billId,
      me.id,
    );
    if (!bill) throw new AppError('not_found', 'There is no such bill on your account.');
    if (ctx.db.one(`SELECT 1 FROM disputes WHERE bill_id = ? AND status = 'open'`, billId)) {
      throw new AppError(
        'conflict',
        'This bill already has a question open. The water office will answer it.',
      );
    }
    const id = ctx.db.run(
      `INSERT INTO disputes (connection_id, bill_id, note, opened_by, opened_at) VALUES (?, ?, ?, 'customer', ?)`,
      me.id,
      billId,
      note,
      ctx.clock.now(),
    ).lastId;
    audit(ctx, actor, 'dispute.opened', 'dispute', id, { billId });
    return { id };
  });
}
