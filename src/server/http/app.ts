import { Hono, type Context } from 'hono';
import { toCsv } from '../../domain/csv.ts';
import { AppError } from '../../shared/errors.ts';
import { verifyAuditChain } from '../audit.ts';
import { OFFICE, requireStaff, type Actor, type Ctx } from '../context.ts';
import { randomBytes } from '../crypto.ts';
import { verifyLedger } from '../journal.ts';
import * as adjustments from '../services/adjustments.ts';
import { customerLogin, login, logout, resolveSession } from '../services/auth.ts';
import * as billing from '../services/billing.ts';
import * as customer from '../services/customer.ts';
import * as disconnections from '../services/disconnections.ts';
import * as faults from '../services/faults.ts';
import * as imports from '../services/imports.ts';
import * as payments from '../services/payments.ts';
import * as periods from '../services/periods.ts';
import * as privacy from '../services/privacy.ts';
import * as readings from '../services/readings.ts';
import * as reports from '../services/reports.ts';
import * as setup from '../services/setup.ts';
import { clearCookie, readCookie, writeCookie, type CookieMode } from './cookies.ts';

export interface AppOptions {
  ctx: Ctx;
  cookieMode?: CookieMode;
  /** One structured line per request: no names, no phone numbers, no bodies. */
  log?: (line: {
    rid: string;
    method: string;
    path: string;
    status: number;
    ms: number;
    error?: string;
  }) => void;
}

export type AppEnv = {
  Variables: { actor: Actor; csrf: string; token: string; rid: string; errName: string };
};

const STAFF_COOKIE = 'maji_session';
const CUSTOMER_COOKIE = 'maji_customer';
export const APP_HEADER = 'maji-pay';

/** The headers a real deployment sends. A static host cannot, so the demo carries a CSP in a meta tag instead. */
export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};

const int = (v: string | undefined, what = 'id'): number => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new AppError('validation', `That ${what} is not valid.`);
  return n;
};

/** Reads a JSON object body, refusing anything larger than the limit or that is not an object. */
async function body(c: Context, max: number): Promise<Record<string, unknown>> {
  const declared = Number(c.req.header('content-length') ?? 0);
  if (declared > max) throw new AppError('too_large', 'That request is too large.');
  const text = await c.req.text();
  if (text.length > max) throw new AppError('too_large', 'That request is too large.');
  if (text === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError('validation', 'The request was not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AppError('validation', 'The request must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Maps what the database says to something a person can read. Never returns SQL, paths or a stack trace. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const msg = err instanceof Error ? err.message : '';
  if (msg.includes('period_closed'))
    return new AppError('period_closed', 'That month is closed, so it cannot be changed.');
  if (msg.includes('billed:'))
    return new AppError(
      'conflict',
      'The bills for this month are already made, so readings are frozen. Record a correction as an adjustment.',
    );
  if (msg.includes('duplicate_reading'))
    return new AppError('conflict', 'This meter already has a reading for the month.');
  if (msg.includes('backwards:'))
    return new AppError(
      'validation',
      'A reading cannot be lower than the previous one. If the meter was replaced, record the replacement.',
    );
  if (msg.includes('append-only'))
    return new AppError(
      'forbidden',
      'Records of money and readings cannot be edited. Record a correction instead.',
    );
  if (msg.includes('invariant'))
    return new AppError('conflict', 'That would break an accounting rule, so nothing was changed.');
  return new AppError('invariant', 'Something went wrong. Nothing was changed.');
}

export function createApp(opts: AppOptions): Hono<AppEnv> {
  const { ctx } = opts;
  const mode: CookieMode = opts.cookieMode ?? 'http';
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    const started = ctx.clock.now();
    const rid = Array.from(randomBytes(6), (b) => b.toString(16).padStart(2, '0')).join('');
    c.set('rid', rid);
    await next();
    c.header('x-request-id', rid);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v);
    const error = c.get('errName');
    opts.log?.({
      rid,
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      ms: ctx.clock.now() - started,
      ...(error ? { error } : {}),
    });
  });

  app.onError((err, c) => {
    const e = toAppError(err);
    if (e.code === 'invariant') c.set('errName', err instanceof Error ? err.name : 'error');
    if (e.retryAfterSec !== undefined) c.header('Retry-After', String(e.retryAfterSec));
    return c.json(
      { error: { code: e.code, message: e.message, ...(e.field ? { field: e.field } : {}) } },
      e.status as 400,
    );
  });

  // Every state change must say it comes from this app, and (once signed in) carry the session's CSRF token.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.header('x-requested-with') !== APP_HEADER) {
      throw new AppError('forbidden', 'That request did not come from this app.');
    }
    await next();
  });

  const guard =
    (kind: 'staff' | 'customer', cookie: string, message: string) =>
    async (c: Context<AppEnv>, next: () => Promise<void>) => {
      const token = readCookie(c, mode, cookie);
      const s = resolveSession(ctx, token, kind);
      if (!s) throw new AppError('unauthenticated', message);
      if (c.req.method !== 'GET' && c.req.header('x-csrf-token') !== s.csrf) {
        throw new AppError('forbidden', 'Your session needs refreshing. Reload the page.');
      }
      c.set('actor', s.actor);
      c.set('csrf', s.csrf);
      c.set('token', token as string);
      await next();
    };
  const staff = guard('staff', STAFF_COOKIE, 'Sign in to continue.');
  const cust = guard('customer', CUSTOMER_COOKIE, 'Open your account first.');

  const A = (c: Context<AppEnv>): Actor => c.get('actor');
  const B = (c: Context) => body(c, ctx.cfg.maxBodyBytes);
  const period = (c: Context): string | undefined => {
    const p = c.req.query('period');
    if (p === undefined) return undefined;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) throw new AppError('validation', 'That month is not valid.');
    return p;
  };

  app.get('/api/health', (c) => c.json({ data: { ok: true } }));

  // ---- staff auth -------------------------------------------------------------------------------------------
  app.post('/api/auth/login', async (c) => {
    const b = await B(c);
    const s = await login(ctx, str(b.username), str(b.pin));
    writeCookie(c, mode, STAFF_COOKIE, s.token, ctx.cfg.sessionMaxMs / 1000);
    return c.json({ data: { user: s.actor, csrf: s.csrf } });
  });
  app.get('/api/auth/session', staff, (c) => c.json({ data: { user: A(c), csrf: c.get('csrf') } }));
  app.post('/api/auth/logout', async (c) => {
    logout(ctx, readCookie(c, mode, STAFF_COOKIE));
    clearCookie(c, mode, STAFF_COOKIE);
    return c.json({ data: { ok: true } });
  });

  // ---- the meter round (reader, treasurer, manager) ------------------------------------------------------------
  app.get('/api/routes', staff, (c) => c.json({ data: readings.listRoutes(ctx, A(c)) }));
  app.get('/api/routes/:id/round', staff, (c) =>
    c.json({ data: readings.roundView(ctx, A(c), int(c.req.param('id'))) }),
  );
  app.post('/api/routes/:id/submit', staff, (c) =>
    c.json({ data: readings.submitRound(ctx, A(c), int(c.req.param('id'))) }),
  );
  app.post('/api/readings', staff, async (c) => {
    const b = await B(c);
    return c.json(
      {
        data: readings.recordReading(ctx, A(c), { meterId: int(String(b.meterId), 'meter'), value: b.value }),
      },
      201,
    );
  });
  app.post('/api/readings/estimate', staff, async (c) => {
    const b = await B(c);
    return c.json(
      {
        data: readings.recordEstimate(ctx, A(c), {
          meterId: int(String(b.meterId), 'meter'),
          reason: b.reason,
          note: b.note,
          ...(b.useM3 === undefined ? {} : { useM3: b.useM3 }),
        }),
      },
      201,
    );
  });
  app.post('/api/readings/replace-meter', staff, async (c) => {
    const b = await B(c);
    return c.json(
      {
        data: readings.replaceMeter(ctx, A(c), {
          meterId: int(String(b.meterId), 'meter'),
          finalReading: b.finalReading,
          newMeterNo: b.newMeterNo,
          openingReading: b.openingReading,
          reason: b.reason,
        }),
      },
      201,
    );
  });
  app.post('/api/readings/correct', staff, async (c) => {
    const b = await B(c);
    return c.json({
      data: readings.correctReading(ctx, A(c), {
        meterId: int(String(b.meterId), 'meter'),
        value: b.value,
        reason: b.reason,
      }),
    });
  });
  app.get('/api/production', staff, (c) => c.json({ data: readings.productionView(ctx, A(c)) }));
  app.post('/api/production', staff, async (c) => {
    const b = await B(c);
    return c.json({ data: readings.recordProduction(ctx, A(c), { value: b.value, reason: b.reason }) });
  });
  app.get('/api/faults', staff, (c) =>
    c.json({ data: faults.listFaults(ctx, A(c), c.req.query('status') === 'all' ? 'all' : 'open') }),
  );
  app.post('/api/faults', staff, async (c) => {
    const b = await B(c);
    return c.json(
      {
        data: faults.reportFault(ctx, A(c), {
          kind: b.kind,
          zoneId: b.zoneId,
          accountId: b.accountId,
          description: b.description,
        }),
      },
      201,
    );
  });
  app.post('/api/faults/:id/resolve', staff, async (c) => {
    faults.resolveFault(ctx, A(c), int(c.req.param('id')), (await B(c)).resolution);
    return c.json({ data: { ok: true } });
  });

  // ---- the office: review, bills, money -------------------------------------------------------------------------
  app.get('/api/review', staff, (c) => c.json({ data: readings.reviewQueue(ctx, A(c)) }));
  app.post('/api/readings/:id/review', staff, async (c) => {
    readings.reviewReading(ctx, A(c), int(c.req.param('id')), (await B(c)).note);
    return c.json({ data: { ok: true } });
  });
  app.post('/api/bills/run', staff, (c) => c.json({ data: billing.runBills(ctx, A(c)) }, 201));
  app.get('/api/bills', staff, (c) => {
    const p = period(c) ?? '';
    return c.json({
      data: {
        run: billing.runSummary(
          ctx,
          A(c),
          p ||
            ctx.db.one<{ period: string }>(`SELECT period FROM periods WHERE status = 'open'`)?.period ||
            '',
        ),
        bills: billing.listBills(
          ctx,
          A(c),
          p ||
            ctx.db.one<{ period: string }>(`SELECT period FROM periods WHERE status = 'open'`)?.period ||
            '',
        ),
      },
    });
  });
  app.get('/api/bills/:id', staff, (c) =>
    c.json({ data: billing.getBill(ctx, A(c), int(c.req.param('id'))) }),
  );
  app.get('/api/dashboard', staff, (c) => c.json({ data: reports.dashboard(ctx, A(c), period(c)) }));
  app.get('/api/structure', staff, (c) => c.json({ data: setup.listStructure(ctx, A(c)) }));
  app.get('/api/tariff-words', staff, (c) => c.json({ data: reports.tariffWords(ctx, A(c)) }));
  app.get('/api/customers', staff, (c) => {
    const q = c.req.query('q');
    return c.json({
      data: reports.listCustomers(ctx, A(c), {
        ...(q ? { q } : {}),
        owingOnly: c.req.query('owing') === '1',
      }),
    });
  });
  app.get('/api/customers/:id', staff, (c) =>
    c.json({ data: reports.customerDetail(ctx, A(c), int(c.req.param('id'))) }),
  );
  app.get('/api/customers/:id/export', staff, (c) =>
    c.json({ data: privacy.exportCustomerData(ctx, A(c), int(c.req.param('id'))) }),
  );
  app.post('/api/customers', staff, async (c) =>
    c.json({ data: setup.addCustomer(ctx, A(c), (await B(c)) as unknown as setup.CustomerInput) }, 201),
  );
  app.post('/api/customers/:id/erase', staff, (c) => {
    privacy.eraseCustomer(ctx, A(c), int(c.req.param('id')));
    return c.json({ data: { ok: true } });
  });
  app.post('/api/customers/:id/close', staff, (c) => {
    privacy.closeAccount(ctx, A(c), int(c.req.param('id')));
    return c.json({ data: { ok: true } });
  });
  app.put('/api/tariff', staff, async (c) =>
    c.json({ data: setup.setTariff(ctx, A(c), (await B(c)) as unknown as setup.TariffInput) }, 201),
  );
  app.get('/api/payments', staff, (c) => c.json({ data: payments.listPayments(ctx, A(c), period(c)) }));
  app.get('/api/receipts/:n', staff, (c) =>
    c.json({ data: payments.receiptView(ctx, A(c), int(c.req.param('n'), 'receipt number')) }),
  );
  app.get('/api/exceptions', staff, (c) =>
    c.json({ data: imports.listExceptions(ctx, A(c), c.req.query('status') === 'all' ? 'all' : 'open') }),
  );
  app.get('/api/imports', staff, (c) => c.json({ data: imports.listImports(ctx, A(c)) }));
  app.get('/api/imports/:id/rows', staff, (c) =>
    c.json({ data: imports.importRows(ctx, A(c), int(c.req.param('id'))) }),
  );
  app.post('/api/imports', staff, async (c) => {
    const b = await B(c);
    return c.json(
      { data: imports.importStatement(ctx, A(c), { filename: str(b.filename), text: str(b.text) }) },
      201,
    );
  });
  app.post('/api/exceptions/:id/resolve', staff, async (c) => {
    const b = await B(c);
    return c.json({
      data: imports.resolveUnmatched(
        ctx,
        A(c),
        int(c.req.param('id')),
        int(String(b.connectionId), 'account'),
        b.note,
      ),
    });
  });
  app.post('/api/exceptions/:id/park', staff, async (c) => {
    imports.parkException(ctx, A(c), int(c.req.param('id')), (await B(c)).note);
    return c.json({ data: { ok: true } });
  });
  app.post('/api/exceptions/:id/dismiss', staff, async (c) => {
    imports.dismissException(ctx, A(c), int(c.req.param('id')), (await B(c)).note);
    return c.json({ data: { ok: true } });
  });
  app.get('/api/adjustments', staff, (c) =>
    c.json({ data: adjustments.listAdjustments(ctx, A(c), c.req.query('status')) }),
  );
  app.post('/api/adjustments', staff, async (c) =>
    c.json(
      {
        data: adjustments.requestAdjustment(
          ctx,
          A(c),
          (await B(c)) as unknown as adjustments.AdjustmentInput,
        ),
      },
      201,
    ),
  );
  app.post('/api/adjustments/:id/decision', staff, async (c) => {
    const b = await B(c);
    adjustments.decideAdjustment(ctx, A(c), int(c.req.param('id')), b.decision, b.note);
    return c.json({ data: { ok: true } });
  });
  app.get('/api/disputes', staff, (c) =>
    c.json({ data: adjustments.listDisputes(ctx, A(c), c.req.query('status') === 'all' ? 'all' : 'open') }),
  );
  app.post('/api/disputes', staff, async (c) => {
    const b = await B(c);
    return c.json({ data: adjustments.openDispute(ctx, A(c), { billId: b.billId, note: b.note }) }, 201);
  });
  app.post('/api/disputes/:id/resolve', staff, async (c) => {
    const b = await B(c);
    return c.json({
      data: adjustments.resolveDispute(ctx, A(c), int(c.req.param('id')), {
        outcome: b.outcome,
        amount: b.amount,
        note: b.note,
      }),
    });
  });
  app.get('/api/disconnections', staff, (c) => c.json({ data: disconnections.disconnectionView(ctx, A(c)) }));
  app.post('/api/disconnections/:id/approve', staff, async (c) =>
    c.json({
      data: disconnections.approveDisconnection(ctx, A(c), int(c.req.param('id')), (await B(c)).note),
    }),
  );
  app.post('/api/disconnections/:id/defer', staff, async (c) => {
    const b = await B(c);
    return c.json({
      data: disconnections.deferDisconnection(ctx, A(c), int(c.req.param('id')), b.days, b.note),
    });
  });
  app.post('/api/disconnections/:id/reconnect', staff, async (c) => {
    disconnections.approveReconnection(ctx, A(c), int(c.req.param('id')), (await B(c)).note);
    return c.json({ data: { ok: true } });
  });
  app.get('/api/reminders', staff, (c) => c.json({ data: reports.reminderDrafts(ctx, A(c)) }));
  app.get('/api/period', staff, (c) => c.json({ data: periods.closingSummary(ctx, A(c)) }));
  app.post('/api/period/close', staff, (c) => c.json({ data: periods.closePeriod(ctx, A(c)) }));
  app.get('/api/reports/arrears.csv', staff, (c) => {
    requireStaff(A(c), OFFICE);
    const rows = reports.listCustomers(ctx, A(c), { owingOnly: true });
    const csv = toCsv(
      ['account', 'name', 'route', 'balance', 'status'],
      rows.map((r) => [r.accountNo, r.name, r.route, r.balance, r.status]),
    );
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="arrears.csv"',
    });
  });
  app.get('/api/audit', staff, (c) => {
    requireStaff(A(c), ['manager']);
    const limit = Math.min(200, int(c.req.query('limit') ?? '50', 'limit'));
    return c.json({
      data: {
        intact: verifyAuditChain(ctx) === null,
        items: ctx.db.all(
          'SELECT id, at, actor_kind, actor_name, action, entity_type, entity_id, detail FROM audit_log ORDER BY id DESC LIMIT ?',
          limit,
        ),
      },
    });
  });
  app.get('/api/ledger/verify', staff, (c) => {
    requireStaff(A(c), ['treasurer', 'manager', 'viewer']);
    return c.json({ data: verifyLedger(ctx) });
  });

  // ---- customers ----------------------------------------------------------------------------------------------
  app.post('/api/customer/login', async (c) => {
    const b = await B(c);
    const client =
      c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local';
    const s = customerLogin(ctx, { account: str(b.account), phone: str(b.phone), client });
    writeCookie(c, mode, CUSTOMER_COOKIE, s.token, ctx.cfg.customerMaxMs / 1000);
    return c.json({ data: { csrf: s.csrf, customer: { name: s.actor.name } } });
  });
  app.post('/api/customer/logout', async (c) => {
    logout(ctx, readCookie(c, mode, CUSTOMER_COOKIE));
    clearCookie(c, mode, CUSTOMER_COOKIE);
    return c.json({ data: { ok: true } });
  });
  app.get('/api/customer/session', cust, (c) =>
    c.json({ data: { csrf: c.get('csrf'), customer: { name: A(c).name } } }),
  );
  app.get('/api/customer/overview', cust, (c) => c.json({ data: customer.customerOverview(ctx, A(c)) }));
  app.get('/api/customer/statement', cust, (c) => c.json({ data: customer.customerStatement(ctx, A(c)) }));
  app.get('/api/customer/bills/:id', cust, (c) =>
    c.json({ data: billing.getBill(ctx, A(c), int(c.req.param('id'))) }),
  );
  app.get('/api/customer/payments', cust, (c) => c.json({ data: customer.recentRequests(ctx, A(c)) }));
  app.post('/api/customer/payments', cust, async (c) =>
    c.json(
      { data: await customer.startPayment(ctx, A(c), (await B(c)) as unknown as customer.StartInput) },
      202,
    ),
  );
  app.get('/api/customer/payments/:id', cust, async (c) =>
    c.json({ data: await customer.refreshRequest(ctx, A(c), c.req.param('id') ?? '', c.req.query('phone')) }),
  );
  app.post('/api/customer/payments/:id/retry', cust, async (c) =>
    c.json({
      data: await customer.refreshRequest(ctx, A(c), c.req.param('id') ?? '', str((await B(c)).phone)),
    }),
  );
  app.get('/api/customer/receipts/:n', cust, (c) =>
    c.json({ data: payments.receiptView(ctx, A(c), int(c.req.param('n'), 'receipt number')) }),
  );
  app.post('/api/customer/faults', cust, async (c) => {
    const b = await B(c);
    return c.json(
      { data: customer.reportFaultAsCustomer(ctx, A(c), { kind: b.kind, description: b.description }) },
      201,
    );
  });
  app.post('/api/customer/disputes', cust, async (c) => {
    const b = await B(c);
    return c.json(
      { data: customer.openDisputeAsCustomer(ctx, A(c), { billId: b.billId, note: b.note }) },
      201,
    );
  });

  app.notFound((c) =>
    c.json({ error: { code: 'not_found', message: 'There is nothing at that address.' } }, 404),
  );
  return app;
}
