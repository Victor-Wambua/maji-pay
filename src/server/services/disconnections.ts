import { overduePastGrace } from '../../domain/ageing.ts';
import { AppError } from '../../shared/errors.ts';
import { formatKes } from '../../shared/money.ts';
import { addDays, nairobiDate } from '../../shared/time.ts';
import { audit } from '../audit.ts';
import { OFFICE, requireStaff, type Actor, type Ctx } from '../context.ts';
import { post } from '../journal.ts';
import {
  balanceOf,
  cleanText,
  isDisconnected,
  openPeriod,
  requireConnection,
  tariffFor,
  today,
  whole,
} from '../queries.ts';
import { accountAgeing } from './accounts.ts';

export interface Candidate {
  connectionId: number;
  accountNo: string;
  name: string;
  landmark: string;
  balance: number;
  /** The part of the balance that is unpaid and past the grace days. */
  overdue: number;
  oldestDaysOverdue: number;
  /** The fee that approving would add to the account. */
  reconnectionFee: number;
}

export interface DisconnectionView {
  rule: { graceDays: number; threshold: number; reconnectionFee: number };
  candidates: Candidate[];
  deferred: { connectionId: number; accountNo: string; until: string; note: string }[];
  /** Disconnected, and the account is clear: a person can reconnect. */
  readyToReconnect: { connectionId: number; accountNo: string; name: string; disconnectedAt: number }[];
  /** Disconnected and still owing: shown with what must be paid first. */
  waitingForPayment: {
    connectionId: number;
    accountNo: string;
    name: string;
    toPay: number;
    disconnectedAt: number;
  }[];
  excludedForDispute: number;
}

/**
 * Who is on the list, by a rule the manager can read: unpaid amounts more than the grace days past due add up to at least
 * the threshold. A customer with an open dispute is left off, one the manager deferred stays off until the date, and a
 * customer already disconnected is not listed again. Nothing here disconnects anyone (docs/DECISIONS.md ADR-11).
 */
export function disconnectionView(ctx: Ctx, actor: Actor): DisconnectionView {
  requireStaff(actor, OFFICE);
  const asOf = today(ctx);
  const { row } = tariffFor(ctx, openPeriod(ctx));
  const rule = { graceDays: row.grace_days, threshold: row.disconnect_threshold };
  const candidates: Candidate[] = [];
  const deferred: DisconnectionView['deferred'] = [];
  let excluded = 0;
  const conns = ctx.db.all<{ id: number; account_no: string; landmark: string; name: string }>(
    `SELECT c.id, c.account_no, c.landmark, cu.name FROM connections c JOIN customers cu ON cu.id = c.customer_id
     WHERE c.status = 'active' ORDER BY c.account_no`,
  );
  const readyToReconnect: DisconnectionView['readyToReconnect'] = [];
  const waiting: DisconnectionView['waitingForPayment'] = [];
  for (const c of conns) {
    const bal = balanceOf(ctx, c.id).balance;
    const dis = ctx.db.one<{ id: number; decided_at: number }>(
      `SELECT d.id, d.decided_at FROM disconnections d WHERE d.connection_id = ? AND d.decision = 'approved'
         AND NOT EXISTS (SELECT 1 FROM reconnections r WHERE r.disconnection_id = d.id) ORDER BY d.id DESC LIMIT 1`,
      c.id,
    );
    if (dis) {
      if (bal <= 0)
        readyToReconnect.push({
          connectionId: c.id,
          accountNo: c.account_no,
          name: c.name,
          disconnectedAt: dis.decided_at,
        });
      else
        waiting.push({
          connectionId: c.id,
          accountNo: c.account_no,
          name: c.name,
          toPay: bal,
          disconnectedAt: dis.decided_at,
        });
      continue;
    }
    const ageing = accountAgeing(ctx, c.id, asOf);
    const o = overduePastGrace(ageing, rule);
    if (!o.listed) continue;
    const def = ctx.db.one<{ defer_until: string; note: string }>(
      `SELECT defer_until, note FROM disconnections WHERE connection_id = ? AND decision = 'deferred' AND defer_until > ? ORDER BY id DESC LIMIT 1`,
      c.id,
      asOf,
    );
    if (def) {
      deferred.push({ connectionId: c.id, accountNo: c.account_no, until: def.defer_until, note: def.note });
      continue;
    }
    if (ctx.db.one(`SELECT 1 FROM disputes WHERE connection_id = ? AND status = 'open'`, c.id)) {
      excluded += 1;
      continue;
    }
    candidates.push({
      connectionId: c.id,
      accountNo: c.account_no,
      name: c.name,
      landmark: c.landmark,
      balance: bal,
      overdue: o.amount,
      oldestDaysOverdue: Math.max(...ageing.items.filter((i) => i.remaining > 0).map((i) => i.daysOverdue)),
      reconnectionFee: row.reconnection_fee,
    });
  }
  return {
    rule: { ...rule, reconnectionFee: row.reconnection_fee },
    candidates,
    deferred,
    readyToReconnect,
    waitingForPayment: waiting,
    excludedForDispute: excluded,
  };
}

/** The manager approves a disconnection. The account must be on the list now; the reconnection fee becomes a visible charge. */
export function approveDisconnection(
  ctx: Ctx,
  actor: Actor,
  connectionId: number,
  note: unknown,
): { feeAdjustmentId: number | null } {
  const staff = requireStaff(actor, ['manager']);
  const text = cleanText(note, 3, 200, 'note', 'The note');
  return ctx.db.tx(() => {
    requireConnection(ctx, connectionId);
    const view = disconnectionView(ctx, actor);
    const c = view.candidates.find((x) => x.connectionId === connectionId);
    if (!c)
      throw new AppError(
        'conflict',
        'This account is not on the list now. It may have been paid, deferred or disconnected already.',
      );
    const period = openPeriod(ctx);
    const fee = view.rule.reconnectionFee;
    let feeId: number | null = null;
    if (fee > 0) {
      feeId = ctx.db.run(
        `INSERT INTO adjustments (connection_id, direction, kind, amount, reason, status, requested_at, decided_by, decided_at, decision_note, period)
         VALUES (?, 'charge', 'reconnection_fee', ?, 'Reconnection fee after disconnection', 'approved', ?, ?, ?, ?, ?)`,
        connectionId,
        fee,
        ctx.clock.now(),
        staff.id,
        ctx.clock.now(),
        'Charged when the disconnection was approved',
        period,
      ).lastId;
      post(
        ctx,
        actor,
        {
          kind: 'reconnection_fee',
          refType: 'adjustment',
          refId: feeId,
          memo: `Reconnection fee ${c.accountNo}`,
        },
        [
          { account: '1100', debit: fee },
          { account: '4100', credit: fee },
        ],
      );
    }
    const id = ctx.db.run(
      `INSERT INTO disconnections (connection_id, decision, overdue_amount, fee_adjustment_id, note, decided_by, decided_at)
       VALUES (?, 'approved', ?, ?, ?, ?, ?)`,
      connectionId,
      c.overdue,
      feeId,
      text,
      staff.id,
      ctx.clock.now(),
    ).lastId;
    audit(ctx, actor, 'disconnection.approved', 'disconnection', id, {
      connectionId,
      overdue: c.overdue,
      fee,
    });
    return { feeAdjustmentId: feeId };
  });
}

/** The manager leaves someone off the list for a while, and says why. They come back on it after the date if still unpaid. */
export function deferDisconnection(
  ctx: Ctx,
  actor: Actor,
  connectionId: number,
  days: unknown,
  note: unknown,
): { until: string } {
  const staff = requireStaff(actor, ['manager']);
  const n = whole(days, 'days', 'Days to wait', 1, 90);
  const text = cleanText(note, 3, 200, 'note', 'The note');
  return ctx.db.tx(() => {
    const c = disconnectionView(ctx, actor).candidates.find((x) => x.connectionId === connectionId);
    if (!c) throw new AppError('conflict', 'This account is not on the list now.');
    const until = addDays(today(ctx), n);
    ctx.db.run(
      `INSERT INTO disconnections (connection_id, decision, defer_until, overdue_amount, note, decided_by, decided_at)
       VALUES (?, 'deferred', ?, ?, ?, ?, ?)`,
      connectionId,
      until,
      c.overdue,
      text,
      staff.id,
      ctx.clock.now(),
    );
    audit(ctx, actor, 'disconnection.deferred', 'connection', connectionId, { until, days: n });
    return { until };
  });
}

/**
 * Reconnection is a person's decision, never automatic: the account must be clear (balance at or below zero, which
 * includes the reconnection fee) and the manager records it.
 */
export function approveReconnection(ctx: Ctx, actor: Actor, connectionId: number, note: unknown): void {
  const staff = requireStaff(actor, ['manager']);
  const text = cleanText(note, 3, 200, 'note', 'The note');
  ctx.db.tx(() => {
    requireConnection(ctx, connectionId);
    const dis = ctx.db.one<{ id: number }>(
      `SELECT d.id FROM disconnections d WHERE d.connection_id = ? AND d.decision = 'approved'
         AND NOT EXISTS (SELECT 1 FROM reconnections r WHERE r.disconnection_id = d.id) ORDER BY d.id DESC LIMIT 1`,
      connectionId,
    );
    if (!dis) throw new AppError('conflict', 'This account is not disconnected.');
    const bal = balanceOf(ctx, connectionId).balance;
    if (bal > 0) {
      throw new AppError(
        'conflict',
        `The account still owes ${formatKes(bal)}, including the reconnection fee. Reconnect after it is paid.`,
      );
    }
    ctx.db.run(
      'INSERT INTO reconnections (disconnection_id, note, decided_by, decided_at) VALUES (?, ?, ?, ?)',
      dis.id,
      text,
      staff.id,
      ctx.clock.now(),
    );
    audit(ctx, actor, 'reconnection.approved', 'connection', connectionId, {});
  });
}
