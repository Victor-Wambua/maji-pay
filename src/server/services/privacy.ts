import { AppError } from '../../shared/errors.ts';
import { nairobiDate } from '../../shared/time.ts';
import { audit } from '../audit.ts';
import { requireStaff, type Actor, type Ctx } from '../context.ts';
import { balanceOf, requireConnection } from '../queries.ts';
import { statementEntries } from './accounts.ts';

/** Everything the app holds about one household, as JSON, for the customer's request or the scheme's own records. */
export function exportCustomerData(ctx: Ctx, actor: Actor, connectionId: number) {
  requireStaff(actor, ['manager']);
  const c = requireConnection(ctx, connectionId);
  const cust = ctx.db.one<{ name: string; phone_masked: string; erased: number; left_on: string | null }>(
    'SELECT name, phone_masked, erased, left_on FROM customers WHERE id = ?',
    c.customer_id,
  );
  audit(ctx, actor, 'customer.exported', 'connection', connectionId, {});
  return {
    exportedFor: c.account_no,
    customer: {
      name: cust?.name,
      phoneMasked: cust?.phone_masked,
      erased: cust?.erased === 1,
      leftOn: cust?.left_on ?? null,
    },
    account: { accountNo: c.account_no, plot: c.landmark, connectedOn: c.connected_on, status: c.status },
    meters: ctx.db.all(
      'SELECT meter_no, installed_on FROM meters WHERE connection_id = ? ORDER BY id',
      connectionId,
    ),
    readings: ctx.db.all(
      `SELECT r.period, r.kind, r.value, r.use_m3, r.reason FROM readings r JOIN meters m ON m.id = r.meter_id
       WHERE m.connection_id = ? ORDER BY r.period, r.id`,
      connectionId,
    ),
    statement: statementEntries(ctx, connectionId),
    balance: balanceOf(ctx, connectionId).balance,
    note: 'A phone number is never held in full: only a keyed hash and this masked copy.',
  };
}

/**
 * Removes a customer's name and phone hash and masked number and ends their sessions. The money records stay, because the
 * scheme must keep them; a masked number already written to an immutable payment row stays with them (a decision to take
 * with the scheme's data-protection lead, see docs/PRODUCT.md).
 */
export function eraseCustomer(ctx: Ctx, actor: Actor, connectionId: number): void {
  requireStaff(actor, ['manager']);
  ctx.db.tx(() => {
    const c = requireConnection(ctx, connectionId);
    ctx.db.run(
      `UPDATE customers SET name = 'Erased customer', phone_hash = 'erased', phone_masked = 'erased', erased = 1 WHERE id = ?`,
      c.customer_id,
    );
    ctx.db.run(`UPDATE payment_requests SET phone_masked = 'erased' WHERE connection_id = ?`, connectionId);
    ctx.db.run('DELETE FROM sessions WHERE connection_id = ?', connectionId);
    audit(ctx, actor, 'customer.erased', 'connection', connectionId, {});
  });
}

/** A household that has left: the account must be clear. It stops being read and billed; the history stays. */
export function closeAccount(ctx: Ctx, actor: Actor, connectionId: number): void {
  requireStaff(actor, ['manager']);
  ctx.db.tx(() => {
    const c = requireConnection(ctx, connectionId);
    if (c.status === 'closed') return;
    const bal = balanceOf(ctx, connectionId).balance;
    if (bal !== 0)
      throw new AppError(
        'conflict',
        'An account can be closed only when it owes nothing and is not in credit.',
      );
    ctx.db.run(`UPDATE connections SET status = 'closed' WHERE id = ?`, connectionId);
    ctx.db.run('UPDATE customers SET left_on = ? WHERE id = ?', nairobiDate(ctx.clock.now()), c.customer_id);
    ctx.db.run('DELETE FROM sessions WHERE connection_id = ?', connectionId);
    audit(ctx, actor, 'account.closed', 'connection', connectionId, {});
  });
}
