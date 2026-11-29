import { computeCharge, type Charge } from '../../domain/tariff.ts';
import { settleUse, START, type TrueUpState } from '../../domain/usage.ts';
import { AppError } from '../../shared/errors.ts';
import { addDays, formatPeriod } from '../../shared/time.ts';
import { audit } from '../audit.ts';
import {
  OFFICE,
  OFFICE_AND_VIEWER,
  requireCustomer,
  requireStaff,
  type Actor,
  type Ctx,
} from '../context.ts';
import { post } from '../journal.ts';
import { balanceOf, isDisconnected, openPeriod, requireConnection, tariffFor, today } from '../queries.ts';
import { accountAgeing } from './accounts.ts';
import { effectiveReading, reviewQueue } from './readings.ts';

export interface RunResult {
  period: string;
  bills: number;
  totalBilled: number;
  billedM3: number;
  estimatedM3: number;
  skippedDisconnected: number;
}

interface Pending {
  connectionId: number;
  accountNo: string;
  movement: number;
  estimated: boolean;
  charge: Charge;
  state: TrueUpState;
  previousBalance: number;
  estimatedUse: number;
}

/**
 * The bill run. Refused until every route is submitted, every flagged reading, estimate and meter replacement has a
 * decision, and every meter has a reading. Then one bill per connection is made in one transaction: the standing
 * charge, the tiered use, and (as a snapshot, not a line) the balance brought forward. A disconnected account is not
 * billed. Bills are never edited afterwards: a correction is an adjustment (docs/DECISIONS.md ADR-06).
 */
export function runBills(ctx: Ctx, actor: Actor): RunResult {
  const staff = requireStaff(actor, OFFICE);
  return ctx.db.tx(() => {
    const period = openPeriod(ctx);
    if (ctx.db.one('SELECT 1 FROM bill_runs WHERE period = ?', period)) {
      throw new AppError('conflict', `Bills for ${formatPeriod(period)} were already made.`);
    }
    const q = reviewQueue(ctx, actor);
    const unsubmitted = q.routes.filter((r) => !r.submitted);
    if (unsubmitted.length > 0) {
      throw new AppError(
        'conflict',
        `${unsubmitted.map((r) => r.name).join(', ')} not submitted yet. Ask the reader to submit the round.`,
      );
    }
    if (q.missing.length > 0) {
      throw new AppError(
        'conflict',
        `${q.missing.length} ${q.missing.length === 1 ? 'meter has' : 'meters have'} no reading. Read ${q.missing.length === 1 ? 'it' : 'them'} or record an estimate.`,
      );
    }
    if (q.openCount > 0) {
      throw new AppError(
        'conflict',
        `${q.openCount} ${q.openCount === 1 ? 'reading needs' : 'readings need'} a decision first. Open the review list.`,
      );
    }

    const { row: trow, tariff } = tariffFor(ctx, period);
    const billDate = today(ctx);
    const dueDate = addDays(billDate, trow.due_days);
    const pending: Pending[] = [];
    let skipped = 0;
    const conns = ctx.db.all<{ id: number; account_no: string }>(
      `SELECT id, account_no FROM connections WHERE status = 'active' ORDER BY route_id, route_seq`,
    );
    for (const c of conns) {
      if (isDisconnected(ctx, c.id)) {
        skipped += 1;
        continue;
      }
      const meters = ctx.db.all<{ id: number }>(
        'SELECT id FROM meters WHERE connection_id = ? ORDER BY id',
        c.id,
      );
      let real = 0;
      let hasReal = false;
      let est = 0;
      for (const m of meters) {
        const r = effectiveReading(ctx, m.id, period);
        if (!r) continue;
        if (r.kind === 'estimate') est += r.use_m3 ?? 0;
        else {
          hasReal = true;
          real += r.use_m3 ?? 0;
        }
      }
      const last = ctx.db.one<{ trueup_estimated_after: number; trueup_credit_after: number }>(
        'SELECT trueup_estimated_after, trueup_credit_after FROM bills WHERE connection_id = ? ORDER BY period DESC LIMIT 1',
        c.id,
      );
      const before: TrueUpState = last
        ? { estimatedSinceReal: last.trueup_estimated_after, credit: last.trueup_credit_after }
        : START;
      const settled = settleUse(
        before,
        hasReal ? { kind: 'real', use: real } : { kind: 'estimate', use: est },
      );
      pending.push({
        connectionId: c.id,
        accountNo: c.account_no,
        movement: hasReal ? real : est,
        estimated: !hasReal,
        charge: computeCharge(tariff, settled.bill),
        state: settled.state,
        previousBalance: balanceOf(ctx, c.id).balance,
        estimatedUse: hasReal ? 0 : est,
      });
    }

    const totalBilled = pending.reduce((n, p) => n + p.charge.total, 0);
    const billedM3 = pending.reduce((n, p) => n + p.charge.use, 0);
    const estimatedM3 = pending.reduce((n, p) => n + p.estimatedUse, 0);
    const runId = ctx.db.run(
      `INSERT INTO bill_runs (period, tariff_id, bill_date, bills_count, total_billed, billed_m3, estimated_m3, run_by, run_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      period,
      trow.id,
      billDate,
      pending.length,
      totalBilled,
      billedM3,
      estimatedM3,
      staff.id,
      ctx.clock.now(),
    ).lastId;
    for (const p of pending) {
      const billId = ctx.db.run(
        `INSERT INTO bills (connection_id, period, bill_run_id, tariff_id, bill_date, due_date, use_m3, movement_m3, estimated,
                            trueup_estimated_after, trueup_credit_after, total, previous_balance, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        p.connectionId,
        period,
        runId,
        trow.id,
        billDate,
        dueDate,
        p.charge.use,
        p.movement,
        p.estimated ? 1 : 0,
        p.state.estimatedSinceReal,
        p.state.credit,
        p.charge.total,
        p.previousBalance,
        ctx.clock.now(),
      ).lastId;
      if (p.charge.standing > 0) {
        ctx.db.run(
          `INSERT INTO bill_lines (bill_id, kind, seq, from_m3, to_m3, m3, rate, amount) VALUES (?, 'standing', 0, NULL, NULL, 0, ?, ?)`,
          billId,
          p.charge.standing,
          p.charge.standing,
        );
      }
      for (const l of p.charge.lines) {
        ctx.db.run(
          `INSERT INTO bill_lines (bill_id, kind, seq, from_m3, to_m3, m3, rate, amount) VALUES (?, 'band', ?, ?, ?, ?, ?, ?)`,
          billId,
          l.seq,
          l.fromM3,
          l.toM3,
          l.m3,
          l.rate,
          l.amount,
        );
      }
      if (p.charge.total > 0) {
        post(
          ctx,
          actor,
          { kind: 'bill', refType: 'bill', refId: billId, memo: `Bill ${p.accountNo} ${period}` },
          [
            { account: '1100', debit: p.charge.total },
            { account: '4000', credit: p.charge.total },
          ],
        );
      }
    }
    const result: RunResult = {
      period,
      bills: pending.length,
      totalBilled,
      billedM3,
      estimatedM3,
      skippedDisconnected: skipped,
    };
    audit(ctx, actor, 'bills.run', 'bill_run', runId, { ...result });
    return result;
  });
}

export interface BillView {
  id: number;
  period: string;
  accountNo: string;
  customerName: string;
  landmark: string;
  billDate: string;
  dueDate: string;
  useM3: number;
  movementM3: number;
  estimated: boolean;
  total: number;
  previousBalance: number;
  /** Total due when the bill was made: the balance brought forward plus this bill. */
  amountDue: number;
  remaining: number;
  lines: {
    kind: 'standing' | 'band';
    seq: number;
    fromM3: number | null;
    toM3: number | null;
    m3: number;
    rate: number;
    amount: number;
  }[];
  tariffName: string;
  /** Cubic metres billed on estimates that the next real reading will true up, or credit still to use. */
  trueUp: { estimatedPending: number; creditM3: number };
  dispute: { id: number; status: string } | null;
}

interface BillRow {
  id: number;
  connection_id: number;
  period: string;
  bill_date: string;
  due_date: string;
  use_m3: number;
  movement_m3: number;
  estimated: number;
  trueup_estimated_after: number;
  trueup_credit_after: number;
  total: number;
  previous_balance: number;
  tariff_id: number;
}

function toView(ctx: Ctx, b: BillRow, showName: boolean): BillView {
  const c = requireConnection(ctx, b.connection_id);
  const cust = ctx.db.one<{ name: string }>('SELECT name FROM customers WHERE id = ?', c.customer_id);
  const remaining =
    accountAgeing(ctx, c.id).items.find((i) => i.id === `b${String(b.id).padStart(8, '0')}`)?.remaining ?? 0;
  const dispute = ctx.db.one<{ id: number; status: string }>(
    'SELECT id, status FROM disputes WHERE bill_id = ? ORDER BY id DESC LIMIT 1',
    b.id,
  );
  return {
    id: b.id,
    period: b.period,
    accountNo: c.account_no,
    customerName: showName ? (cust?.name ?? '') : '',
    landmark: c.landmark,
    billDate: b.bill_date,
    dueDate: b.due_date,
    useM3: b.use_m3,
    movementM3: b.movement_m3,
    estimated: b.estimated === 1,
    total: b.total,
    previousBalance: b.previous_balance,
    amountDue: b.previous_balance + b.total,
    remaining,
    lines: ctx.db
      .all<{
        kind: 'standing' | 'band';
        seq: number;
        from_m3: number | null;
        to_m3: number | null;
        m3: number;
        rate: number;
        amount: number;
      }>(
        'SELECT kind, seq, from_m3, to_m3, m3, rate, amount FROM bill_lines WHERE bill_id = ? ORDER BY seq',
        b.id,
      )
      .map((l) => ({
        kind: l.kind,
        seq: l.seq,
        fromM3: l.from_m3,
        toM3: l.to_m3,
        m3: l.m3,
        rate: l.rate,
        amount: l.amount,
      })),
    tariffName:
      ctx.db.one<{ name: string }>('SELECT name FROM tariffs WHERE id = ?', b.tariff_id)?.name ?? '',
    trueUp: { estimatedPending: b.trueup_estimated_after, creditM3: b.trueup_credit_after },
    dispute: dispute ?? null,
  };
}

export function getBill(ctx: Ctx, actor: Actor, billId: number): BillView {
  const b = ctx.db.one<BillRow>('SELECT * FROM bills WHERE id = ?', billId);
  if (!b) throw new AppError('not_found', 'There is no such bill.');
  if (actor.kind === 'customer') {
    const me = requireCustomer(actor);
    if (b.connection_id !== me.id) throw new AppError('not_found', 'There is no such bill.');
    return toView(ctx, b, false);
  }
  requireStaff(actor, OFFICE_AND_VIEWER);
  return toView(ctx, b, actor.kind === 'staff' && actor.role !== 'viewer');
}

export interface BillRunView {
  period: string;
  billDate: string;
  bills: number;
  totalBilled: number;
  billedM3: number;
  estimatedM3: number;
  runBy: string;
}

export function runSummary(ctx: Ctx, actor: Actor, period: string): BillRunView | null {
  requireStaff(actor, OFFICE_AND_VIEWER);
  const r = ctx.db.one<{
    bill_date: string;
    bills_count: number;
    total_billed: number;
    billed_m3: number;
    estimated_m3: number;
    name: string;
  }>(
    `SELECT r.bill_date, r.bills_count, r.total_billed, r.billed_m3, r.estimated_m3, u.display_name AS name
     FROM bill_runs r JOIN users u ON u.id = r.run_by WHERE r.period = ?`,
    period,
  );
  return r
    ? {
        period,
        billDate: r.bill_date,
        bills: r.bills_count,
        totalBilled: r.total_billed,
        billedM3: r.billed_m3,
        estimatedM3: r.estimated_m3,
        runBy: r.name,
      }
    : null;
}

export function listBills(ctx: Ctx, actor: Actor, period: string) {
  requireStaff(actor, OFFICE);
  return ctx.db
    .all<BillRow>('SELECT * FROM bills WHERE period = ? ORDER BY connection_id', period)
    .map((b) => toView(ctx, b, true));
}
