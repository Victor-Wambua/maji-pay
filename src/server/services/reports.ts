import { bandLabel } from '../../domain/tariff.ts';
import { formatKes } from '../../shared/money.ts';
import { formatDateString } from '../../shared/time.ts';
import { OFFICE, OFFICE_AND_VIEWER, requireStaff, type Actor, type Ctx } from '../context.ts';
import { ledgerIsSound, verifyLedger } from '../journal.ts';
import {
  balanceOf,
  isDisconnected,
  openPeriod,
  requireConnection,
  tariffFor,
  today as todayOf,
} from '../queries.ts';
import { accountAgeing, statementEntries, type StatementEntry } from './accounts.ts';
import { disconnectionView } from './disconnections.ts';
import { periodFigures, listPeriods, type PeriodFigures } from './periods.ts';

export interface Dashboard {
  period: string;
  open: boolean;
  figures: PeriodFigures;
  trend: PeriodFigures[];
  ageing: {
    notDue: number;
    d1to30: number;
    d31to60: number;
    d61to90: number;
    over90: number;
    owed: number;
    credit: number;
    accountsOwing: number;
  };
  topConsumers: { accountNo: string; landmark: string; useM3: number; estimated: boolean; total: number }[];
  counts: {
    openExceptions: number;
    openFaults: number;
    pendingAdjustments: number;
    openDisputes: number;
    onDisconnectionList: number;
    disconnected: number;
    activeAccounts: number;
    unsubmittedRoutes: number;
  };
  recentFaults: { id: number; kind: string; zone: string | null; description: string; reportedAt: number }[];
  ledgerSound: boolean;
  scheme: string;
}

const count = (ctx: Ctx, sql: string, ...p: (string | number)[]): number =>
  ctx.db.one<{ n: number }>(sql, ...p)?.n ?? 0;

/** One page for the committee chair and the treasurer: money, water, arrears, trouble spots, and what needs a person. */
export function dashboard(ctx: Ctx, actor: Actor, period?: string): Dashboard {
  requireStaff(actor, OFFICE_AND_VIEWER);
  const open = openPeriod(ctx);
  const p = period ?? open;
  const figures = periodFigures(ctx, p);
  const conns = ctx.db.all<{ id: number }>(`SELECT id FROM connections WHERE status = 'active'`);
  const ageing = {
    notDue: 0,
    d1to30: 0,
    d31to60: 0,
    d61to90: 0,
    over90: 0,
    owed: 0,
    credit: 0,
    accountsOwing: 0,
  };
  for (const c of conns) {
    const a = accountAgeing(ctx, c.id);
    ageing.notDue += a.buckets.notDue;
    ageing.d1to30 += a.buckets.d1to30;
    ageing.d31to60 += a.buckets.d31to60;
    ageing.d61to90 += a.buckets.d61to90;
    ageing.over90 += a.buckets.over90;
    ageing.owed += a.owed;
    ageing.credit += a.credit;
    if (a.owed > 0) ageing.accountsOwing += 1;
  }
  const routes = ctx.db.all<{ id: number }>('SELECT id FROM routes');
  const unsubmitted = routes.filter(
    (r) => !ctx.db.one('SELECT 1 FROM round_submissions WHERE route_id = ? AND period = ?', r.id, open),
  ).length;
  const isOffice = actor.kind === 'staff' && actor.role !== 'viewer';
  return {
    period: p,
    open: p === open,
    figures,
    trend: listPeriods(ctx, actor).slice(0, 6).reverse(),
    ageing,
    topConsumers: ctx.db
      .all<{ account_no: string; landmark: string; use_m3: number; estimated: number; total: number }>(
        `SELECT c.account_no, c.landmark, b.use_m3, b.estimated, b.total FROM bills b JOIN connections c ON c.id = b.connection_id
         WHERE b.period = ? ORDER BY b.use_m3 DESC, c.account_no LIMIT 5`,
        p,
      )
      .map((r) => ({
        accountNo: r.account_no,
        landmark: r.landmark,
        useM3: r.use_m3,
        estimated: r.estimated === 1,
        total: r.total,
      })),
    counts: {
      openExceptions: count(ctx, `SELECT COUNT(*) AS n FROM exceptions WHERE status = 'open'`),
      openFaults: count(ctx, `SELECT COUNT(*) AS n FROM faults WHERE status = 'open'`),
      pendingAdjustments: count(ctx, `SELECT COUNT(*) AS n FROM adjustments WHERE status = 'requested'`),
      openDisputes: count(ctx, `SELECT COUNT(*) AS n FROM disputes WHERE status = 'open'`),
      onDisconnectionList: isOffice ? disconnectionCount(ctx, actor) : 0,
      disconnected: conns.filter((c) => isDisconnected(ctx, c.id)).length,
      activeAccounts: conns.length,
      unsubmittedRoutes: unsubmitted,
    },
    recentFaults: ctx.db
      .all<{ id: number; kind: string; zone: string | null; description: string; reported_at: number }>(
        `SELECT f.id, f.kind, z.name AS zone, f.description, f.reported_at FROM faults f LEFT JOIN zones z ON z.id = f.zone_id
         WHERE f.status = 'open' ORDER BY f.id DESC LIMIT 4`,
      )
      .map((f) => ({
        id: f.id,
        kind: f.kind,
        zone: f.zone,
        description: f.description,
        reportedAt: f.reported_at,
      })),
    ledgerSound: ledgerIsSound(verifyLedger(ctx)),
    scheme: ctx.db.one<{ name: string }>('SELECT name FROM scheme WHERE id = 1')?.name ?? '',
  };
}

function disconnectionCount(ctx: Ctx, actor: Actor): number {
  return disconnectionView(ctx, actor).candidates.length;
}

export interface CustomerRow {
  connectionId: number;
  accountNo: string;
  name: string;
  route: string;
  landmark: string;
  balance: number;
  status: 'active' | 'disconnected';
  lastUseM3: number | null;
}

export function listCustomers(
  ctx: Ctx,
  actor: Actor,
  filter: { q?: string; owingOnly?: boolean } = {},
): CustomerRow[] {
  requireStaff(actor, OFFICE);
  const q = (filter.q ?? '').trim().toLowerCase();
  return ctx.db
    .all<{ id: number; account_no: string; name: string; route: string; landmark: string }>(
      `SELECT c.id, c.account_no, cu.name, r.name AS route, c.landmark FROM connections c
       JOIN customers cu ON cu.id = c.customer_id JOIN routes r ON r.id = c.route_id
       WHERE c.status = 'active' ORDER BY c.account_no`,
    )
    .filter(
      (c) =>
        q === '' ||
        c.account_no.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.landmark.toLowerCase().includes(q),
    )
    .map((c) => {
      const last = ctx.db.one<{ use_m3: number }>(
        'SELECT use_m3 FROM bills WHERE connection_id = ? ORDER BY period DESC LIMIT 1',
        c.id,
      );
      return {
        connectionId: c.id,
        accountNo: c.account_no,
        name: c.name,
        route: c.route,
        landmark: c.landmark,
        balance: balanceOf(ctx, c.id).balance,
        status: isDisconnected(ctx, c.id) ? ('disconnected' as const) : ('active' as const),
        lastUseM3: last?.use_m3 ?? null,
      };
    })
    .filter((c) => !filter.owingOnly || c.balance > 0)
    .slice(0, 300);
}

export interface CustomerDetail {
  connectionId: number;
  accountNo: string;
  name: string;
  phoneMasked: string;
  route: string;
  zone: string;
  landmark: string;
  connectedOn: string;
  status: 'active' | 'disconnected' | 'closed';
  balance: number;
  ageing: ReturnType<typeof accountAgeing>['buckets'];
  meters: { meterNo: string; installedOn: string; current: boolean }[];
  usage: { period: string; useM3: number; estimated: boolean; total: number; billId: number }[];
  statement: StatementEntry[];
  openDisputes: number;
  scheme: string;
}

export function customerDetail(ctx: Ctx, actor: Actor, connectionId: number): CustomerDetail {
  requireStaff(actor, OFFICE);
  const c = requireConnection(ctx, connectionId);
  const cust = ctx.db.one<{ name: string; phone_masked: string }>(
    'SELECT name, phone_masked FROM customers WHERE id = ?',
    c.customer_id,
  );
  const route = ctx.db.one<{ name: string; zone: string }>(
    'SELECT r.name, z.name AS zone FROM routes r JOIN zones z ON z.id = r.zone_id WHERE r.id = ?',
    c.route_id,
  );
  return {
    connectionId,
    accountNo: c.account_no,
    name: cust?.name ?? '',
    phoneMasked: cust?.phone_masked ?? '',
    route: route?.name ?? '',
    zone: route?.zone ?? '',
    landmark: c.landmark,
    connectedOn: c.connected_on,
    status: c.status === 'closed' ? 'closed' : isDisconnected(ctx, connectionId) ? 'disconnected' : 'active',
    balance: balanceOf(ctx, connectionId).balance,
    ageing: accountAgeing(ctx, connectionId).buckets,
    meters: ctx.db
      .all<{ meter_no: string; installed_on: string; retired: number }>(
        `SELECT m.meter_no, m.installed_on, EXISTS (SELECT 1 FROM meter_replacements r WHERE r.old_meter_id = m.id) AS retired
         FROM meters m WHERE m.connection_id = ? ORDER BY m.id`,
        connectionId,
      )
      .map((m) => ({ meterNo: m.meter_no, installedOn: m.installed_on, current: m.retired === 0 })),
    usage: ctx.db
      .all<{ id: number; period: string; use_m3: number; estimated: number; total: number }>(
        'SELECT id, period, use_m3, estimated, total FROM bills WHERE connection_id = ? ORDER BY period DESC LIMIT 12',
        connectionId,
      )
      .map((b) => ({
        period: b.period,
        useM3: b.use_m3,
        estimated: b.estimated === 1,
        total: b.total,
        billId: b.id,
      }))
      .reverse(),
    statement: statementEntries(ctx, connectionId),
    openDisputes: count(
      ctx,
      `SELECT COUNT(*) AS n FROM disputes WHERE connection_id = ? AND status = 'open'`,
      connectionId,
    ),
    scheme: ctx.db.one<{ name: string }>('SELECT name FROM scheme WHERE id = 1')?.name ?? '',
  };
}

/** The tariff as words, for the sign on the wall and the foot of every bill. */
export function tariffWords(ctx: Ctx, actor: Actor): { standing: string; bands: string[]; note: string } {
  requireStaff(actor, OFFICE_AND_VIEWER);
  const { tariff } = tariffFor(ctx, openPeriod(ctx));
  let floor = 0;
  const bands = tariff.bands.map((b, i) => {
    const line = bandLabel({ seq: i + 1, fromM3: floor + 1, toM3: b.upTo });
    floor = b.upTo ?? floor;
    return `${line}: ${formatKes(b.rate)} per m³`;
  });
  return {
    standing: `Standing charge ${formatKes(tariff.standing)} a month`,
    bands,
    note: 'Sample tariff, invented for this demonstration. Not a regulator-approved tariff.',
  };
}

export interface Reminder {
  connectionId: number;
  accountNo: string;
  name: string;
  overdue: number;
  text: string;
}

/** Draft reminder texts for a person to send. The product sends nothing itself (no SMS), and holds no full phone numbers. */
export function reminderDrafts(ctx: Ctx, actor: Actor): Reminder[] {
  requireStaff(actor, OFFICE);
  const asOf = todayOf(ctx);
  const out: Reminder[] = [];
  for (const c of ctx.db.all<{ id: number; account_no: string; name: string }>(
    `SELECT c.id, c.account_no, cu.name FROM connections c JOIN customers cu ON cu.id = c.customer_id WHERE c.status = 'active' ORDER BY c.account_no`,
  )) {
    const a = accountAgeing(ctx, c.id, asOf);
    const overdue = a.buckets.d1to30 + a.buckets.d31to60 + a.buckets.d61to90 + a.buckets.over90;
    if (overdue <= 0) continue;
    const oldest = a.items.find((i) => i.remaining > 0);
    out.push({
      connectionId: c.id,
      accountNo: c.account_no,
      name: c.name,
      overdue,
      text: `Water bill, account ${c.account_no}: ${formatKes(overdue)} is overdue${oldest ? ` (the oldest was due ${formatDateString(oldest.dueOn)})` : ''}. Pay by M-Pesa paybill with your account number, or open the payment page for a prompt. If you have a problem paying, tell the water office before the supply is affected.`,
    });
  }
  return out;
}

/** The two numbers the menu shows: things waiting for a person, and accounts on the disconnection list. */
export function menuCounts(ctx: Ctx, actor: Actor): { toCheck: number; onList: number } {
  requireStaff(actor, OFFICE);
  return {
    toCheck:
      count(ctx, `SELECT COUNT(*) AS n FROM exceptions WHERE status = 'open'`) +
      count(
        ctx,
        `SELECT COUNT(*) AS n FROM adjustments WHERE status = 'requested' AND kind <> 'reconnection_fee'`,
      ) +
      count(ctx, `SELECT COUNT(*) AS n FROM disputes WHERE status = 'open'`) +
      count(ctx, `SELECT COUNT(*) AS n FROM faults WHERE status = 'open'`),
    onList: disconnectionCount(ctx, actor),
  };
}
