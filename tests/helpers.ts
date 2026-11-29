import assert from 'node:assert/strict';
import './guard.ts';
import initSqlJs from 'sql.js';
import { createServer } from '../src/server/bootstrap.ts';
import type { Actor, Config, Ctx } from '../src/server/context.ts';
import { ensureSchema } from '../src/server/db/init.ts';
import { openNodeSqlite } from '../src/server/db/nodeSqlite.ts';
import { openSqlJs } from '../src/server/db/sqljs.ts';
import type { Db } from '../src/server/db/types.ts';
import { createSimulator } from '../src/server/gateway/simulator.ts';
import type {
  CreatePaymentInput,
  GatewayClient,
  GatewayConfig,
  GatewayPayment,
} from '../src/server/gateway/types.ts';
import { GatewayError } from '../src/server/gateway/types.ts';
import { seedDemo } from '../src/server/seed.ts';
import { createUser } from '../src/server/services/auth.ts';
import { runBills } from '../src/server/services/billing.ts';
import { closePeriod } from '../src/server/services/periods.ts';
import {
  recordReading,
  reviewQueue,
  reviewReading,
  submitRound,
} from '../src/server/services/readings.ts';
import * as setup from '../src/server/services/setup.ts';
import { ManualClock } from '../src/shared/time.ts';

export const DRIVER = process.env.MAJI_TEST_DB === 'sqljs' ? 'sqljs' : 'node';
const SQL = await initSqlJs();

export function openDb(): Db {
  return DRIVER === 'sqljs' ? openSqlJs(SQL) : openNodeSqlite();
}

/** 20 November 2026, 10:00 in Nairobi (a Friday). Tests move the clock explicitly and never read the real one. */
export const T0 = Date.UTC(2026, 10, 20, 7, 0, 0);
export const DAY = 86_400_000;
export const H = 3_600_000;

export const TEST_CFG: Partial<Config> = { scryptN: 1024 };

/** The sample tariff: standing 120, first 6 m3 at 40, 7 to 20 at 80, above 20 at 130. Invented. */
export const SAMPLE_TARIFF = {
  name: 'Test tariff',
  standing: 120,
  bands: [
    { upTo: 6, rate: 40 },
    { upTo: 20, rate: 80 },
    { upTo: null, rate: 130 },
  ],
  reconnectionFee: 500,
  dueDays: 14,
  graceDays: 7,
  disconnectThreshold: 500,
};

/** A scriptable gateway: the test decides what each payment looks like at each moment. */
export class StubGateway implements GatewayClient {
  readonly created: { input: CreatePaymentInput; key: string }[] = [];
  readonly payments = new Map<string, GatewayPayment>();
  private byKey = new Map<string, GatewayPayment>();
  cap = 150_000;
  down = false;
  /** The gateway refuses to take the request at all. */
  failCreate = false;
  /** The gateway takes the request and makes the payment, but the answer is lost on the way back. */
  dropResponse = false;
  rateLimit: number | null = null;
  referencePending = false;
  polls = 0;
  private n = 0;
  private readonly clock: ManualClock;
  constructor(clock: ManualClock) {
    this.clock = clock;
  }

  async config(): Promise<GatewayConfig> {
    if (this.down) throw new GatewayError('unreachable', 'down');
    return {
      mode: 'mock',
      moves_real_money: false,
      limits: { publishable_key_max_amount: this.cap },
      scenarios: ['success'],
    };
  }
  async createPayment(input: CreatePaymentInput, key: string) {
    if (this.down || this.failCreate) throw new GatewayError('unreachable', 'down');
    if (this.referencePending) throw new GatewayError('reference_pending', 'in flight');
    const prior = this.byKey.get(key);
    if (prior) return { payment: prior, replayed: true };
    this.created.push({ input, key });
    this.n += 1;
    const now = new Date(this.clock.now()).toISOString();
    const p: GatewayPayment = {
      id: `pay_stub${this.n}`,
      reference: input.reference,
      amount: input.amount,
      currency: 'KES',
      phone_masked: '2547****111',
      status: 'pending',
      created_at: now,
      updated_at: now,
      expires_at: now,
      flags: [],
    };
    this.payments.set(p.id, p);
    this.byKey.set(key, p);
    if (this.dropResponse) throw new GatewayError('unreachable', 'the answer was lost');
    return { payment: p, replayed: false };
  }
  async getPayment(id: string) {
    this.polls += 1;
    if (this.down) throw new GatewayError('unreachable', 'down');
    if (this.rateLimit !== null) throw new GatewayError('rate_limited', 'slow down', this.rateLimit);
    const p = this.payments.get(id);
    if (!p) throw new GatewayError('not_found', 'no such payment');
    return { ...p };
  }
  /** Move a payment to a new state, as the gateway would after the callback and its verification. */
  settle(id: string, patch: Partial<GatewayPayment>): void {
    const p = this.payments.get(id) as GatewayPayment;
    this.payments.set(id, { ...p, ...patch });
  }
  last(): GatewayPayment {
    return [...this.payments.values()].at(-1) as GatewayPayment;
  }
}

export interface Fixture {
  ctx: Ctx;
  clock: ManualClock;
  app: ReturnType<typeof createServer>['app'];
  mock: StubGateway;
  sandbox: StubGateway;
  reader: Actor;
  treasurer: Actor;
  manager: Actor;
  viewer: Actor;
  /** connection id by account number */
  conn: Record<string, number>;
  /** the meter in service by account number */
  meter: Record<string, number>;
  /** the last reading keyed by account number (what the meter shows) */
  cum: Record<string, number>;
  close(): void;
}

/**
 * A small scheme, November 2026 open, the sample tariff, a reader, a treasurer, a manager and a viewer, and a stub
 * gateway. Four households on two routes, no bills yet:
 *
 *   route 1: KJ-0101 (meter reads 100)  KJ-0102 (200)  KJ-0103 (300)      route 2: KJ-0201 (400)
 *
 * Phones are 0700 000 101 .. 0700 000 201. Nothing is read, billed or paid.
 */
export async function fixture(opts: { cfg?: Partial<Config> } = {}): Promise<Fixture> {
  const db = openDb();
  const clock = new ManualClock(T0);
  const mock = new StubGateway(clock);
  const sandbox = new StubGateway(clock);
  const { ctx, app } = createServer({
    db,
    clock,
    cfg: { ...TEST_CFG, ...opts.cfg },
    cookieMode: 'bridge',
    gateways: { gateway_mock: mock, gateway_sandbox: sandbox, simulator: createSimulator(clock) },
  });
  ensureSchema(db);
  const mk = async (
    username: string,
    role: 'reader' | 'treasurer' | 'manager' | 'viewer',
    name: string,
  ): Promise<Actor> => {
    const id = await createUser(ctx, { username, displayName: name, role, pin: '123456' });
    return { kind: 'staff', id, name, role };
  };
  const reader = await mk('reader', 'reader', 'Rita Reader');
  const treasurer = await mk('treasurer', 'treasurer', 'Tom Treasurer');
  const manager = await mk('manager', 'manager', 'Mary Manager');
  const viewer = await mk('viewer', 'viewer', 'Vic Viewer');
  db.run(`INSERT INTO scheme (id, name) VALUES (1, 'Test Scheme')`);
  db.run(`INSERT INTO zones (name) VALUES ('Zone A'), ('Zone B')`);
  db.run(`INSERT INTO routes (name, zone_id) VALUES ('Route 1', 1), ('Route 2', 2)`);
  db.run(`INSERT INTO periods (period, status, opened_at) VALUES ('2026-11', 'open', ?)`, T0);
  setup.setTariff(ctx, manager, SAMPLE_TARIFF);
  const conn: Record<string, number> = {};
  const meter: Record<string, number> = {};
  const cum: Record<string, number> = {};
  const people: [string, string, number, number][] = [
    ['Anna Test', 'MW-0001', 1, 100],
    ['Ben Test', 'MW-0002', 1, 200],
    ['Cy Test', 'MW-0003', 1, 300],
    ['Di Test', 'MW-0004', 2, 400],
  ];
  for (const [i, [name, meterNo, routeId, opening]] of people.entries()) {
    const r = setup.addCustomer(ctx, treasurer, {
      name,
      phone: `0700000${routeId}${String(i + 1).padStart(2, '0')}`,
      routeId,
      landmark: `Plot ${i + 1}`,
      meterNo,
      openingReading: opening,
    });
    conn[r.accountNo] = r.connectionId;
    cum[r.accountNo] = opening;
    meter[r.accountNo] = ctx.db.one<{ id: number }>(
      'SELECT id FROM meters WHERE connection_id = ?',
      r.connectionId,
    )?.id as number;
  }
  return {
    ctx,
    clock,
    app,
    mock,
    sandbox,
    reader,
    treasurer,
    manager,
    viewer,
    conn,
    meter,
    cum,
    close: () => db.close(),
  };
}

/** The full demo scheme, seeded at a fixed moment. */
export async function seeded(): Promise<Fixture> {
  const db = openDb();
  const clock = new ManualClock(T0);
  const mock = new StubGateway(clock);
  const sandbox = new StubGateway(clock);
  const { ctx, app } = createServer({
    db,
    clock,
    cfg: TEST_CFG,
    cookieMode: 'bridge',
    gateways: { gateway_mock: mock, gateway_sandbox: sandbox, simulator: createSimulator(clock) },
  });
  await seedDemo(ctx, clock);
  const user = (role: string): Actor => {
    const u = db.one<{ id: number; display_name: string }>(
      'SELECT id, display_name FROM users WHERE role = ?',
      role,
    ) as { id: number; display_name: string };
    return { kind: 'staff', id: u.id, name: u.display_name, role: role as 'reader' };
  };
  const conn: Record<string, number> = {};
  const meter: Record<string, number> = {};
  for (const c of db.all<{ id: number; account_no: string }>('SELECT id, account_no FROM connections')) {
    conn[c.account_no] = c.id;
    meter[c.account_no] = db.one<{ id: number }>(
      'SELECT m.id FROM meters m WHERE m.connection_id = ? AND NOT EXISTS (SELECT 1 FROM meter_replacements r WHERE r.old_meter_id = m.id) ORDER BY m.id DESC',
      c.id,
    )?.id as number;
  }
  return {
    ctx,
    clock,
    app,
    mock,
    sandbox,
    reader: user('reader'),
    treasurer: user('treasurer'),
    manager: user('manager'),
    viewer: user('viewer'),
    conn,
    meter,
    cum: {},
    close: () => db.close(),
  };
}

/** Keys the readings for the month: `uses` is cubic metres used by account; anyone not listed uses 0. */
export function readMonth(f: Fixture, uses: Record<string, number>, opts: { submit?: boolean } = {}): void {
  for (const [account, m] of Object.entries(f.meter)) {
    f.cum[account] = (f.cum[account] ?? 0) + (uses[account] ?? 0);
    recordReading(f.ctx, f.reader, { meterId: m, value: f.cum[account] });
  }
  if (opts.submit !== false) for (const r of [1, 2]) submitRound(f.ctx, f.reader, r);
}

/** Reviews whatever the review list asks about, so the bill run can go ahead. */
export function reviewAll(f: Fixture): void {
  for (const i of reviewQueue(f.ctx, f.treasurer).items.filter((x) => !x.reviewed)) {
    reviewReading(f.ctx, f.treasurer, i.readingId, 'Checked in the test');
  }
}

/** One whole month: read, review, bill. Returns nothing; look at the bills. */
export function billMonth(f: Fixture, uses: Record<string, number>): void {
  readMonth(f, uses);
  reviewAll(f);
  runBills(f.ctx, f.treasurer);
}

/** Closes the open month and opens the next. */
export function closeMonth(f: Fixture): void {
  closePeriod(f.ctx, f.manager);
}

export const billOf = (f: Fixture, account: string, period: string) =>
  f.ctx.db.one<{
    id: number;
    total: number;
    use_m3: number;
    movement_m3: number;
    estimated: number;
    previous_balance: number;
    due_date: string;
  }>(
    'SELECT id, total, use_m3, movement_m3, estimated, previous_balance, due_date FROM bills WHERE connection_id = ? AND period = ?',
    f.conn[account] as number,
    period,
  );

export const customerActor = (f: Fixture, account: string, name = 'Customer'): Actor => ({
  kind: 'customer',
  id: f.conn[account] as number,
  name,
});

let n = 0;
/** A fresh, valid statement receipt number. */
export const receiptNo = (): string => `TST${String(++n).padStart(7, '0')}`;

/** An HTTP-level client for the Hono app, with a cookie jar like a browser's (through the demo's bridge headers). */
export class Client {
  private readonly f: Fixture;
  private readonly jar = new Map<string, string>();
  csrf = '';
  constructor(f: Fixture) {
    this.f = f;
  }
  async request(
    method: string,
    path: string,
    body?: unknown,
    extra: Record<string, string> = {},
  ): Promise<{ status: number; json: any; headers: Headers }> {
    const headers: Record<string, string> = {
      'x-maji-cookie': [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
      ...(method === 'GET' ? {} : { 'x-requested-with': 'maji-pay', 'content-type': 'application/json' }),
      ...(this.csrf ? { 'x-csrf-token': this.csrf } : {}),
      ...extra,
    };
    const res = await this.f.app.request(`http://maji.test${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const set = res.headers.get('x-maji-set-cookie');
    if (set) {
      for (const c of JSON.parse(`[${set}]`) as { name: string; value: string; maxAge: number }[]) {
        if (c.maxAge === 0) this.jar.delete(c.name);
        else this.jar.set(c.name, c.value);
      }
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* csv or other */
    }
    return { status: res.status, json, headers: res.headers };
  }
  get = (path: string) => this.request('GET', path);
  post = (path: string, body: unknown = {}) => this.request('POST', path, body);
  put = (path: string, body: unknown = {}) => this.request('PUT', path, body);
  async signIn(username: string, pin = '123456'): Promise<void> {
    const r = await this.post('/api/auth/login', { username, pin });
    assert(r.status === 200, `sign-in failed: ${JSON.stringify(r.json)}`);
    this.csrf = r.json.data.csrf;
  }
  async customerSignIn(account: string, phone: string): Promise<{ status: number; json: any }> {
    const r = await this.post('/api/customer/login', { account, phone });
    if (r.status === 200) this.csrf = r.json.data.csrf;
    return r;
  }
}

/** Puts money on an account the way a statement row or a confirmed prompt would. */
export function payAccount(
  f: Fixture,
  account: string | null,
  amount: number,
  extra: Partial<Parameters<typeof recordPaymentImpl>[2]> = {},
) {
  return recordPaymentImpl(f.ctx, f.treasurer, {
    channel: 'paybill',
    provider: 'statement',
    amount,
    externalId: null,
    mpesaReceipt: receiptNo(),
    payerMasked: '2547****111',
    accountRef: account,
    connectionId: account === null ? null : (f.conn[account] as number),
    requestId: null,
    importId: null,
    receivedAt: f.clock.now(),
    ...extra,
  });
}
import { recordPayment as recordPaymentImpl } from '../src/server/services/payments.ts';
