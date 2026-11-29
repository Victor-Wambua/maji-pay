import { AppError } from '../../shared/errors.ts';
import { formatKes } from '../../shared/money.ts';
import { audit } from '../audit.ts';
import { OFFICE, OFFICE_AND_VIEWER, requireStaff, type Actor, type Ctx } from '../context.ts';
import { post } from '../journal.ts';
import { balanceOf, cleanText, openPeriod, requireConnection, whole } from '../queries.ts';

export interface AdjustmentInput {
  connectionId: unknown;
  billId?: unknown;
  direction: unknown;
  kind: unknown;
  amount: unknown;
  reason: unknown;
}

const KINDS = ['waiver', 'dispute', 'correction'] as const;

/**
 * Asks for an adjustment to an account: a credit (waiver, dispute resolution, correction of an over-charge) or a charge
 * (a correction of an under-charge). It changes nothing until a second person approves it. A bill is never edited:
 * this is how a mistake is put right (docs/DECISIONS.md ADR-06).
 */
export function requestAdjustment(ctx: Ctx, actor: Actor, input: AdjustmentInput): { id: number } {
  const staff = requireStaff(actor, OFFICE);
  const direction = input.direction;
  if (direction !== 'credit' && direction !== 'charge') {
    throw new AppError('validation', 'Choose whether this is a credit or a charge.', { field: 'direction' });
  }
  if (!(KINDS as readonly string[]).includes(input.kind as string)) {
    throw new AppError('validation', 'Choose the kind of adjustment.', { field: 'kind' });
  }
  if (direction === 'charge' && input.kind !== 'correction') {
    throw new AppError('validation', 'Only a correction can add a charge.', { field: 'kind' });
  }
  const amount = whole(input.amount, 'amount', 'The amount', 1, 100_000);
  const reason = cleanText(input.reason, 5, 200, 'reason', 'The reason');
  const connectionId = whole(input.connectionId, 'connectionId', 'The account', 1, 1_000_000);
  return ctx.db.tx(() => {
    requireConnection(ctx, connectionId);
    let billId: number | null = null;
    if (input.billId !== undefined && input.billId !== null) {
      billId = whole(input.billId, 'billId', 'The bill', 1, 1_000_000_000);
      const bill = ctx.db.one<{ total: number }>(
        'SELECT total FROM bills WHERE id = ? AND connection_id = ?',
        billId,
        connectionId,
      );
      if (!bill) throw new AppError('not_found', 'That bill is not on this account.');
      if (direction === 'credit' && amount > bill.total) {
        throw new AppError(
          'validation',
          `A credit cannot be more than the bill (${formatKes(bill.total)}).`,
          { field: 'amount' },
        );
      }
    } else if (direction === 'credit' && input.kind !== 'correction') {
      const owed = Math.max(0, balanceOf(ctx, connectionId).balance);
      if (amount > owed) {
        throw new AppError(
          'validation',
          `A waiver cannot be more than the account owes (${formatKes(owed)}).`,
          { field: 'amount' },
        );
      }
    }
    const id = ctx.db.run(
      `INSERT INTO adjustments (connection_id, bill_id, direction, kind, amount, reason, requested_by, requested_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      connectionId,
      billId,
      direction,
      input.kind as string,
      amount,
      reason,
      staff.id,
      ctx.clock.now(),
    ).lastId;
    audit(ctx, actor, 'adjustment.requested', 'adjustment', id, {
      connectionId,
      direction,
      kind: input.kind,
      amount,
      billId,
    });
    return { id };
  });
}

export interface AdjustmentView {
  id: number;
  accountNo: string;
  direction: 'credit' | 'charge';
  kind: string;
  amount: number;
  reason: string;
  status: string;
  requestedBy: string | null;
  requestedAt: number;
  decidedBy: string | null;
  decidedAt: number | null;
  decisionNote: string | null;
  billPeriod: string | null;
}

export function listAdjustments(ctx: Ctx, actor: Actor, status?: string): AdjustmentView[] {
  requireStaff(actor, OFFICE_AND_VIEWER);
  const rows = ctx.db.all<{
    id: number;
    account_no: string;
    direction: 'credit' | 'charge';
    kind: string;
    amount: number;
    reason: string;
    status: string;
    rby: string | null;
    requested_at: number;
    dby: string | null;
    decided_at: number | null;
    decision_note: string | null;
    period: string | null;
  }>(
    `SELECT a.id, c.account_no, a.direction, a.kind, a.amount, a.reason, a.status, ru.display_name AS rby, a.requested_at,
            du.display_name AS dby, a.decided_at, a.decision_note, b.period
     FROM adjustments a JOIN connections c ON c.id = a.connection_id
     LEFT JOIN users ru ON ru.id = a.requested_by LEFT JOIN users du ON du.id = a.decided_by
     LEFT JOIN bills b ON b.id = a.bill_id
     WHERE a.kind <> 'reconnection_fee' ${status ? 'AND a.status = ?' : ''}
     ORDER BY a.id DESC LIMIT 100`,
    ...(status ? [status] : []),
  );
  return rows.map((r) => ({
    id: r.id,
    accountNo: r.account_no,
    direction: r.direction,
    kind: r.kind,
    amount: r.amount,
    reason: r.reason,
    status: r.status,
    requestedBy: r.rby,
    requestedAt: r.requested_at,
    decidedBy: r.dby,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    billPeriod: r.period,
  }));
}

/**
 * The manager decides a request. The person who asked cannot decide it (the database refuses too). Approval books it
 * in the month that is open now and posts it to the journal; the request itself is never altered.
 */
export function decideAdjustment(ctx: Ctx, actor: Actor, id: number, decision: unknown, note: unknown): void {
  const staff = requireStaff(actor, ['manager']);
  if (decision !== 'approve' && decision !== 'reject') {
    throw new AppError('validation', 'Choose approve or reject.', { field: 'decision' });
  }
  const text = cleanText(note, 3, 200, 'note', 'The note');
  ctx.db.tx(() => {
    const a = ctx.db.one<{
      id: number;
      connection_id: number;
      direction: 'credit' | 'charge';
      kind: string;
      amount: number;
      status: string;
      requested_by: number | null;
    }>(
      'SELECT id, connection_id, direction, kind, amount, status, requested_by FROM adjustments WHERE id = ?',
      id,
    );
    if (!a) throw new AppError('not_found', 'There is no such request.');
    if (a.status !== 'requested')
      throw new AppError('conflict', `Someone already decided this: it is ${a.status}.`);
    if (a.requested_by === staff.id) {
      throw new AppError('forbidden', 'You asked for this one, so someone else has to decide it.');
    }
    const period = openPeriod(ctx);
    if (decision === 'reject') {
      ctx.db.run(
        `UPDATE adjustments SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?`,
        staff.id,
        ctx.clock.now(),
        text,
        id,
      );
      audit(ctx, actor, 'adjustment.rejected', 'adjustment', id, { note: text });
      return;
    }
    ctx.db.run(
      `UPDATE adjustments SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = ?, period = ? WHERE id = ?`,
      staff.id,
      ctx.clock.now(),
      text,
      period,
      id,
    );
    post(
      ctx,
      actor,
      {
        kind: `adjustment_${a.direction}`,
        refType: 'adjustment',
        refId: id,
        memo: `Adjustment ${id} approved`,
      },
      a.direction === 'credit'
        ? [
            { account: '5000', debit: a.amount },
            { account: '1100', credit: a.amount },
          ]
        : [
            { account: '1100', debit: a.amount },
            { account: '4000', credit: a.amount },
          ],
    );
    audit(ctx, actor, 'adjustment.approved', 'adjustment', id, {
      amount: a.amount,
      direction: a.direction,
      period,
    });
  });
}

// ---- disputes (staff side) ---------------------------------------------------------------------------------------

export interface DisputeView {
  id: number;
  accountNo: string;
  billId: number;
  billPeriod: string;
  billTotal: number;
  note: string;
  openedBy: string;
  openedAt: number;
  status: string;
  resolution: string | null;
  adjustmentId: number | null;
}

export function listDisputes(ctx: Ctx, actor: Actor, status: 'open' | 'all' = 'open'): DisputeView[] {
  requireStaff(actor, OFFICE);
  return ctx.db
    .all<{
      id: number;
      account_no: string;
      bill_id: number;
      period: string;
      total: number;
      note: string;
      opened_by: string;
      opened_at: number;
      status: string;
      resolution: string | null;
      adjustment_id: number | null;
    }>(
      `SELECT d.id, c.account_no, d.bill_id, b.period, b.total, d.note, d.opened_by, d.opened_at, d.status, d.resolution, d.adjustment_id
       FROM disputes d JOIN connections c ON c.id = d.connection_id JOIN bills b ON b.id = d.bill_id
       ${status === 'open' ? `WHERE d.status = 'open'` : ''} ORDER BY d.id DESC LIMIT 100`,
    )
    .map((d) => ({
      id: d.id,
      accountNo: d.account_no,
      billId: d.bill_id,
      billPeriod: d.period,
      billTotal: d.total,
      note: d.note,
      openedBy: d.opened_by,
      openedAt: d.opened_at,
      status: d.status,
      resolution: d.resolution,
      adjustmentId: d.adjustment_id,
    }));
}

export function openDispute(
  ctx: Ctx,
  actor: Actor,
  input: { billId: unknown; note: unknown },
): { id: number } {
  requireStaff(actor, OFFICE);
  const note = cleanText(input.note, 5, 300, 'note', 'The note');
  const billId = whole(input.billId, 'billId', 'The bill', 1, 1_000_000_000);
  return ctx.db.tx(() => {
    const bill = ctx.db.one<{ connection_id: number }>(
      'SELECT connection_id FROM bills WHERE id = ?',
      billId,
    );
    if (!bill) throw new AppError('not_found', 'There is no such bill.');
    if (ctx.db.one(`SELECT 1 FROM disputes WHERE bill_id = ? AND status = 'open'`, billId)) {
      throw new AppError('conflict', 'This bill already has a question open.');
    }
    const id = ctx.db.run(
      `INSERT INTO disputes (connection_id, bill_id, note, opened_by, opened_at) VALUES (?, ?, ?, 'staff', ?)`,
      bill.connection_id,
      billId,
      note,
      ctx.clock.now(),
    ).lastId;
    audit(ctx, actor, 'dispute.opened', 'dispute', id, { billId });
    return { id };
  });
}

/**
 * Answers a dispute. "No change" closes it with the reason. "Credit" asks for an adjustment, which the manager still has
 * to approve; the dispute records which one. The bill itself is never edited.
 */
export function resolveDispute(
  ctx: Ctx,
  actor: Actor,
  disputeId: number,
  input: { outcome: unknown; amount?: unknown; note: unknown },
): { adjustmentId: number | null } {
  const staff = requireStaff(actor, OFFICE);
  const note = cleanText(input.note, 5, 300, 'note', 'The answer');
  if (input.outcome !== 'no_change' && input.outcome !== 'credit') {
    throw new AppError('validation', 'Choose no change, or a credit.', { field: 'outcome' });
  }
  return ctx.db.tx(() => {
    const d = ctx.db.one<{ id: number; status: string; connection_id: number; bill_id: number }>(
      'SELECT id, status, connection_id, bill_id FROM disputes WHERE id = ?',
      disputeId,
    );
    if (!d) throw new AppError('not_found', 'There is no such question.');
    if (d.status !== 'open') throw new AppError('conflict', 'This question was already answered.');
    let adjustmentId: number | null = null;
    let resolution = `No change to the bill. ${note}`;
    if (input.outcome === 'credit') {
      const amount = whole(input.amount, 'amount', 'The credit', 1, 100_000);
      adjustmentId = requestAdjustment(ctx, actor, {
        connectionId: d.connection_id,
        billId: d.bill_id,
        direction: 'credit',
        kind: 'dispute',
        amount,
        reason: note,
      }).id;
      resolution = `A credit of ${formatKes(amount)} was requested and waits for the manager. ${note}`;
    }
    ctx.db.run(
      `UPDATE disputes SET status = 'resolved', resolution = ?, resolved_by = ?, resolved_at = ?, adjustment_id = ? WHERE id = ?`,
      resolution.slice(0, 400),
      staff.id,
      ctx.clock.now(),
      adjustmentId,
      disputeId,
    );
    audit(ctx, actor, 'dispute.resolved', 'dispute', disputeId, { outcome: input.outcome, adjustmentId });
    return { adjustmentId };
  });
}
