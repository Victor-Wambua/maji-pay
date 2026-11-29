import { normaliseAccount } from '../domain/fuzzy.ts';
import type { Tariff } from '../domain/tariff.ts';
import { AppError } from '../shared/errors.ts';
import { nairobiDate } from '../shared/time.ts';
import type { Ctx } from './context.ts';

export interface ConnectionRow {
  id: number;
  account_no: string;
  customer_id: number;
  route_id: number;
  route_seq: number;
  landmark: string;
  connected_on: string;
  status: 'active' | 'closed';
}

export interface MeterRow {
  id: number;
  connection_id: number;
  meter_no: string;
  installed_on: string;
}

export interface TariffRow {
  id: number;
  name: string;
  effective_period: string;
  standing: number;
  reconnection_fee: number;
  due_days: number;
  grace_days: number;
  disconnect_threshold: number;
}

/** The month that is open now. There is always exactly one. */
export function openPeriod(ctx: Ctx): string {
  const p = ctx.db.one<{ period: string }>(`SELECT period FROM periods WHERE status = 'open'`);
  if (!p) throw new AppError('invariant', 'No month is open. Nothing was changed.');
  return p.period;
}

export const today = (ctx: Ctx): string => nairobiDate(ctx.clock.now());

export function requireConnection(ctx: Ctx, id: number): ConnectionRow {
  const c = ctx.db.one<ConnectionRow>('SELECT * FROM connections WHERE id = ?', id);
  if (!c) throw new AppError('not_found', 'There is no such account.');
  return c;
}

/** Finds an account from what a person typed: case, spaces and dashes do not matter. Exact match only. */
export function connectionByAccount(ctx: Ctx, raw: string): ConnectionRow | undefined {
  const want = normaliseAccount(raw);
  if (want === '') return undefined;
  return ctx.db
    .all<ConnectionRow>(`SELECT * FROM connections WHERE status = 'active'`)
    .find((c) => normaliseAccount(c.account_no) === want);
}

/** The meter now in service on a connection: the newest one, which no replacement has retired. */
export function currentMeter(ctx: Ctx, connectionId: number): MeterRow {
  const m = ctx.db.one<MeterRow>(
    `SELECT m.* FROM meters m
     WHERE m.connection_id = ? AND NOT EXISTS (SELECT 1 FROM meter_replacements r WHERE r.old_meter_id = m.id)
     ORDER BY m.id DESC LIMIT 1`,
    connectionId,
  );
  if (!m) throw new AppError('not_found', 'This account has no meter.');
  return m;
}

export function meterById(ctx: Ctx, id: number): MeterRow {
  const m = ctx.db.one<MeterRow>('SELECT * FROM meters WHERE id = ?', id);
  if (!m) throw new AppError('not_found', 'There is no such meter.');
  return m;
}

/** The tariff in force for a period: the latest one that starts on or before it. */
export function tariffFor(ctx: Ctx, period: string): { row: TariffRow; tariff: Tariff } {
  const row = ctx.db.one<TariffRow>(
    'SELECT * FROM tariffs WHERE effective_period <= ? ORDER BY effective_period DESC LIMIT 1',
    period,
  );
  if (!row) throw new AppError('not_found', 'There is no tariff for this month. Ask the manager to set one.');
  const bands = ctx.db
    .all<{ up_to: number | null; rate: number }>(
      'SELECT up_to, rate FROM tariff_bands WHERE tariff_id = ? ORDER BY seq',
      row.id,
    )
    .map((b) => ({ upTo: b.up_to, rate: b.rate }));
  return { row, tariff: { standing: row.standing, bands } };
}

export interface Balance {
  billed: number;
  charges: number;
  credits: number;
  paid: number;
  /** Positive: the customer owes. Negative: the customer is in credit. */
  balance: number;
}

export function balanceOf(ctx: Ctx, connectionId: number): Balance {
  const b = ctx.db.one<{ billed: number; charges: number; credits: number; paid: number }>(
    'SELECT billed, charges, credits, paid FROM connection_balances WHERE connection_id = ?',
    connectionId,
  );
  if (!b) throw new AppError('not_found', 'There is no such account.');
  return { ...b, balance: b.billed + b.charges - b.credits - b.paid };
}

/** True while the latest approved disconnection has no reconnection after it. Derived, never stored. */
export function isDisconnected(ctx: Ctx, connectionId: number): boolean {
  return (
    ctx.db.one(
      `SELECT 1 FROM disconnections d
       WHERE d.connection_id = ? AND d.decision = 'approved'
         AND NOT EXISTS (SELECT 1 FROM reconnections r WHERE r.disconnection_id = d.id)`,
      connectionId,
    ) !== undefined
  );
}

/** First name and an initial are all a field screen or a report shows: enough to know who, no more. */
export function shortName(name: string): string {
  return name.trim().slice(0, 40);
}

/** Free text from a person: trimmed, control characters removed, length bounded. */
export function cleanText(v: unknown, min: number, max: number, field: string, what: string): string {
  const t =
    typeof v === 'string'
      ? v
          .replace(/[\u0000-\u001f\u007f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  if (t.length < min || t.length > max) {
    throw new AppError('validation', `${what} must be ${min} to ${max} characters.`, { field });
  }
  return t;
}

export function whole(v: unknown, field: string, what: string, min = 0, max = 10_000_000): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
    throw new AppError(
      'validation',
      `${what} must be a whole number from ${min.toLocaleString('en-KE')} to ${max.toLocaleString('en-KE')}.`,
      {
        field,
      },
    );
  }
  return v;
}
