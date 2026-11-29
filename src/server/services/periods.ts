import { nonRevenueWater, type NonRevenueWater } from '../../domain/water.ts';
import { AppError } from '../../shared/errors.ts';
import { tenthsOfPercent } from '../../shared/money.ts';
import { formatPeriod, nextPeriod } from '../../shared/time.ts';
import { audit } from '../audit.ts';
import { OFFICE, OFFICE_AND_VIEWER, requireStaff, type Actor, type Ctx } from '../context.ts';
import { openPeriod } from '../queries.ts';
import { accountAgeing } from './accounts.ts';
import { productionFor } from './readings.ts';

export interface PeriodFigures {
  period: string;
  status: 'open' | 'closed';
  billed: number;
  billedM3: number;
  estimatedM3: number;
  bills: number;
  /** Money booked in the month, identified or not. */
  collected: number;
  /** Money booked in the month that is applied to an account. */
  collectedIdentified: number;
  /** What was owed at the start of the month plus what was billed: the base of the collection rate. */
  dueBase: number;
  /** Tenths of a percent: 783 is 78.3 %. Null when nothing was due. */
  collectionTenths: number | null;
  producedM3: number | null;
  nrw: NonRevenueWater | null;
  arrearsOwed: number;
  /** True when these are the figures frozen at close. */
  frozen: boolean;
}

const n = (ctx: Ctx, sql: string, ...p: (string | number)[]): number =>
  ctx.db.one<{ n: number }>(sql, ...p)?.n ?? 0;

function liveFigures(ctx: Ctx, period: string, status: 'open' | 'closed'): PeriodFigures {
  const run = ctx.db.one<{
    total_billed: number;
    billed_m3: number;
    estimated_m3: number;
    bills_count: number;
  }>('SELECT total_billed, billed_m3, estimated_m3, bills_count FROM bill_runs WHERE period = ?', period);
  const collected = n(ctx, 'SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE period = ?', period);
  const collectedIdentified = n(
    ctx,
    'SELECT COALESCE(SUM(p.amount), 0) AS n FROM payments p JOIN allocations a ON a.payment_id = p.id WHERE p.period = ?',
    period,
  );
  const opening =
    n(ctx, 'SELECT COALESCE(SUM(total), 0) AS n FROM bills WHERE period < ?', period) +
    n(
      ctx,
      `SELECT COALESCE(SUM(amount), 0) AS n FROM adjustments WHERE status = 'approved' AND direction = 'charge' AND period < ?`,
      period,
    ) -
    n(
      ctx,
      `SELECT COALESCE(SUM(amount), 0) AS n FROM adjustments WHERE status = 'approved' AND direction = 'credit' AND period < ?`,
      period,
    ) -
    n(
      ctx,
      'SELECT COALESCE(SUM(p.amount), 0) AS n FROM payments p JOIN allocations a ON a.payment_id = p.id WHERE p.period < ?',
      period,
    );
  const billed = run?.total_billed ?? 0;
  const dueBase = Math.max(0, opening) + billed;
  const produced = productionFor(ctx, period).producedM3;
  const billedM3 = run?.billed_m3 ?? 0;
  return {
    period,
    status,
    billed,
    billedM3,
    estimatedM3: run?.estimated_m3 ?? 0,
    bills: run?.bills_count ?? 0,
    collected,
    collectedIdentified,
    dueBase,
    collectionTenths: dueBase > 0 ? Math.min(1000, tenthsOfPercent(collectedIdentified, dueBase)) : null,
    producedM3: produced,
    nrw:
      produced !== null && produced > 0 && run ? nonRevenueWater(produced, billedM3, run.estimated_m3) : null,
    arrearsOwed: 0,
    frozen: false,
  };
}

/** The month's figures: live while open, as frozen at the close once closed. */
export function periodFigures(ctx: Ctx, period: string): PeriodFigures {
  const p = ctx.db.one<{ status: 'open' | 'closed'; summary: string | null }>(
    'SELECT status, summary FROM periods WHERE period = ?',
    period,
  );
  if (!p) throw new AppError('not_found', 'There is no such month.');
  if (p.status === 'closed' && p.summary)
    return { ...(JSON.parse(p.summary) as PeriodFigures), frozen: true };
  return liveFigures(ctx, period, p.status);
}

export interface ClosingSummary {
  figures: PeriodFigures;
  blockers: string[];
  warnings: string[];
  openExceptions: number;
  pendingAdjustments: number;
  promptsInFlight: number;
  canClose: boolean;
  nextPeriod: string;
}

export function closingSummary(ctx: Ctx, actor: Actor): ClosingSummary {
  requireStaff(actor, OFFICE_AND_VIEWER);
  const period = openPeriod(ctx);
  const figures = liveFigures(ctx, period, 'open');
  const billed = ctx.db.one('SELECT 1 FROM bill_runs WHERE period = ?', period) !== undefined;
  const promptsInFlight = n(
    ctx,
    `SELECT COUNT(*) AS n FROM payment_requests WHERE state IN ('sending', 'awaiting')`,
  );
  const openExceptions = n(ctx, `SELECT COUNT(*) AS n FROM exceptions WHERE status = 'open'`);
  const pendingAdjustments = n(ctx, `SELECT COUNT(*) AS n FROM adjustments WHERE status = 'requested'`);
  const blockers: string[] = [];
  if (!billed) blockers.push(`The bills for ${formatPeriod(period)} have not been made.`);
  if (promptsInFlight > 0) {
    blockers.push(
      `${promptsInFlight} ${promptsInFlight === 1 ? 'prompt is' : 'prompts are'} still waiting for an answer from the gateway.`,
    );
  }
  const warnings: string[] = [];
  if (openExceptions > 0)
    warnings.push(
      `${openExceptions} payment ${openExceptions === 1 ? 'item still needs' : 'items still need'} a person. They stay open after the close.`,
    );
  if (pendingAdjustments > 0)
    warnings.push(
      `${pendingAdjustments} adjustment ${pendingAdjustments === 1 ? 'request is' : 'requests are'} waiting for approval. If approved later they book in the next month.`,
    );
  if (figures.producedM3 === null)
    warnings.push('The source meter has no reading this month, so non-revenue water cannot be worked out.');
  return {
    figures,
    blockers,
    warnings,
    openExceptions,
    pendingAdjustments,
    promptsInFlight,
    canClose: blockers.length === 0,
    nextPeriod: nextPeriod(period),
  };
}

/**
 * Closes the month. The figures are frozen as they stand; from then on readings, bills and adjustments for the month are
 * refused by the database, the next month opens, and money that arrives later is booked in the next month (docs/DECISIONS.md
 * ADR-10). A closed month cannot be reopened.
 */
export function closePeriod(ctx: Ctx, actor: Actor): { closed: string; opened: string } {
  const staff = requireStaff(actor, ['manager']);
  return ctx.db.tx(() => {
    const summary = closingSummary(ctx, actor);
    if (!summary.canClose) throw new AppError('conflict', summary.blockers[0] as string);
    const period = summary.figures.period;
    const ageing = ctx.db
      .all<{ id: number }>(`SELECT id FROM connections WHERE status = 'active'`)
      .reduce((sum, c) => sum + accountAgeing(ctx, c.id).owed, 0);
    const frozen: PeriodFigures = { ...summary.figures, status: 'closed', arrearsOwed: ageing, frozen: true };
    ctx.db.run(
      `UPDATE periods SET status = 'closed', closed_at = ?, closed_by = ?, summary = ? WHERE period = ?`,
      ctx.clock.now(),
      staff.id,
      JSON.stringify(frozen),
      period,
    );
    const next = nextPeriod(period);
    ctx.db.run(
      `INSERT INTO periods (period, status, opened_at) VALUES (?, 'open', ?)`,
      next,
      ctx.clock.now(),
    );
    audit(ctx, actor, 'period.closed', 'period', null, {
      period,
      next,
      billed: frozen.billed,
      collected: frozen.collected,
    });
    return { closed: period, opened: next };
  });
}

export function listPeriods(ctx: Ctx, actor: Actor): PeriodFigures[] {
  requireStaff(actor, OFFICE_AND_VIEWER);
  return ctx.db
    .all<{ period: string }>('SELECT period FROM periods ORDER BY period DESC LIMIT 12')
    .map((p) => periodFigures(ctx, p.period));
}
