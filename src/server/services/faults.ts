import { AppError } from '../../shared/errors.ts';
import { audit } from '../audit.ts';
import { FIELD, OFFICE, OFFICE_AND_VIEWER, requireStaff, type Actor, type Ctx } from '../context.ts';
import { cleanText } from '../queries.ts';
import { FAULT_KINDS, type FaultKind } from './customer.ts';

export interface FaultView {
  id: number;
  kind: FaultKind;
  zone: string | null;
  accountNo: string | null;
  description: string;
  reportedBy: string;
  reportedAt: number;
  status: string;
  resolution: string | null;
  resolvedAt: number | null;
}

export function listFaults(ctx: Ctx, actor: Actor, status: 'open' | 'all' = 'open'): FaultView[] {
  requireStaff(actor, [...OFFICE_AND_VIEWER, 'reader']);
  return ctx.db
    .all<{
      id: number;
      kind: FaultKind;
      zone: string | null;
      account_no: string | null;
      description: string;
      reported_by: string;
      reported_at: number;
      status: string;
      resolution: string | null;
      resolved_at: number | null;
    }>(
      `SELECT f.id, f.kind, z.name AS zone, c.account_no, f.description, f.reported_by, f.reported_at, f.status, f.resolution, f.resolved_at
       FROM faults f LEFT JOIN zones z ON z.id = f.zone_id LEFT JOIN connections c ON c.id = f.connection_id
       ${status === 'open' ? `WHERE f.status = 'open'` : ''} ORDER BY f.id DESC LIMIT 100`,
    )
    .map((f) => ({
      id: f.id,
      kind: f.kind,
      zone: f.zone,
      accountNo: f.account_no,
      description: f.description,
      reportedBy: f.reported_by,
      reportedAt: f.reported_at,
      status: f.status,
      resolution: f.resolution,
      resolvedAt: f.resolved_at,
    }));
}

/** A reader or the office reports a leak, a burst or a dead meter, by zone and optionally by account. */
export function reportFault(
  ctx: Ctx,
  actor: Actor,
  input: { kind: unknown; zoneId: unknown; accountId?: unknown; description: unknown },
): { id: number } {
  requireStaff(actor, FIELD);
  if (!FAULT_KINDS.includes(input.kind as FaultKind)) {
    throw new AppError('validation', 'Choose what kind of problem it is.', { field: 'kind' });
  }
  const description = cleanText(input.description, 3, 300, 'description', 'The description');
  const zoneId = typeof input.zoneId === 'number' ? input.zoneId : null;
  if (zoneId !== null && !ctx.db.one('SELECT 1 FROM zones WHERE id = ?', zoneId)) {
    throw new AppError('validation', 'Choose a zone.', { field: 'zoneId' });
  }
  const accountId = typeof input.accountId === 'number' ? input.accountId : null;
  if (accountId !== null && !ctx.db.one('SELECT 1 FROM connections WHERE id = ?', accountId)) {
    throw new AppError('validation', 'Choose an account.', { field: 'accountId' });
  }
  return ctx.db.tx(() => {
    const id = ctx.db.run(
      `INSERT INTO faults (kind, zone_id, connection_id, description, reported_by, reported_at) VALUES (?, ?, ?, ?, 'staff', ?)`,
      input.kind as string,
      zoneId,
      accountId,
      description,
      ctx.clock.now(),
    ).lastId;
    audit(ctx, actor, 'fault.reported', 'fault', id, { kind: input.kind, zoneId });
    return { id };
  });
}

export function resolveFault(ctx: Ctx, actor: Actor, id: number, resolution: unknown): void {
  const staff = requireStaff(actor, OFFICE);
  const text = cleanText(resolution, 3, 200, 'resolution', 'The note');
  ctx.db.tx(() => {
    const f = ctx.db.one<{ status: string }>('SELECT status FROM faults WHERE id = ?', id);
    if (!f) throw new AppError('not_found', 'There is no such report.');
    if (f.status !== 'open') throw new AppError('conflict', 'This report is already resolved.');
    ctx.db.run(
      `UPDATE faults SET status = 'resolved', resolved_by = ?, resolved_at = ?, resolution = ? WHERE id = ?`,
      staff.id,
      ctx.clock.now(),
      text,
      id,
    );
    audit(ctx, actor, 'fault.resolved', 'fault', id, {});
  });
}
