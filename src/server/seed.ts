import { DEMO_ACCOUNTS, SCHEME_NAME } from '../shared/demoAccounts.ts';
import { SAMPLE_KNOWN_PROMPT_RECEIPT } from '../shared/sampleStatement.ts';
import { periodOf, prevPeriod, startOfNairobiDate, type TimeControl } from '../shared/time.ts';
import type { Actor, Ctx, Role } from './context.ts';
import { SYSTEM } from './context.ts';
import { ensureSchema } from './db/init.ts';
import { balanceOf } from './queries.ts';
import { createUser } from './services/auth.ts';
import { runBills } from './services/billing.ts';
import { openDisputeAsCustomer, reportFaultAsCustomer } from './services/customer.ts';
import { approveDisconnection } from './services/disconnections.ts';
import { decideAdjustment, requestAdjustment } from './services/adjustments.ts';
import { reportFault, resolveFault } from './services/faults.ts';
import { recordPayment } from './services/payments.ts';
import { closePeriod } from './services/periods.ts';
import {
  recordEstimate,
  recordProduction,
  recordReading,
  replaceMeter,
  reviewQueue,
  reviewReading,
  roundView,
  submitRound,
} from './services/readings.ts';
import * as setup from './services/setup.ts';

/**
 * Builds a small scheme with a believable history by running the real services, in order, with the clock moved back:
 * three closed months (readings, review, bills, payments, a disconnection, an estimate that was trued up, a meter
 * replacement, a leak), then the open month with two of the three routes already read and one waiting for the
 * visitor. Every name, number and receipt is made up. Same seed, same scheme.
 */
interface Seeded {
  name: string;
  landmark: string;
  base: number;
}

const ROUTES: { name: string; zone: number; people: Seeded[] }[] = [
  {
    name: 'Route 1 · Upper Kijito',
    zone: 1,
    people: [
      { name: 'Wanjiru K.', landmark: 'Plot 4, green gate', base: 9 },
      { name: 'Otieno M.', landmark: 'Behind the chapel', base: 12 },
      { name: 'Amina H.', landmark: 'Plot 11, blue door', base: 7 },
      { name: 'Kamau N.', landmark: 'Plot 12, corner shop', base: 15 },
      { name: 'Chebet R.', landmark: 'Plot 15, tank on the roof', base: 22 },
      { name: 'Mutua L.', landmark: 'Plot 19, red gate', base: 6 },
      { name: 'Njeri W.', landmark: 'Plot 21, by the acacia', base: 10 },
      { name: 'Barasa P.', landmark: 'Plot 24, next to the clinic', base: 8 },
    ],
  },
  {
    name: 'Route 2 · Market Road',
    zone: 2,
    people: [
      { name: 'Akinyi O.', landmark: 'Market, stall 3', base: 30 },
      { name: 'Mwende S.', landmark: 'Market Road, plot 2', base: 11 },
      { name: 'Kiprop T.', landmark: 'Plot 7, above the pharmacy', base: 9 },
      { name: 'Fatuma A.', landmark: 'Plot 9, two storeys', base: 14 },
      { name: 'Gitau J.', landmark: 'Plot 12, white wall', base: 8 },
      { name: 'Naliaka V.', landmark: 'Plot 16, brown gate', base: 13 },
      { name: 'Odhiambo B.', landmark: 'Plot 18, near the bus stage', base: 5 },
      { name: 'Moraa C.', landmark: 'Plot 20, mabati roof', base: 10 },
    ],
  },
  {
    name: 'Route 3 · Riverside',
    zone: 3,
    people: [
      { name: 'Wafula D.', landmark: 'Riverside, plot 1', base: 16 },
      { name: 'Jepkoech E.', landmark: 'Plot 3, by the footbridge', base: 9 },
      { name: 'Salim M.', landmark: 'Plot 5, yellow wall', base: 12 },
      { name: 'Auma G.', landmark: 'Plot 6, yellow door', base: 7 },
      { name: 'Njuguna F.', landmark: 'Plot 8, big mango tree', base: 20 },
      { name: 'Halima Y.', landmark: 'Plot 10, grey gate', base: 6 },
      { name: 'Kibet Z.', landmark: 'Plot 13, blue roof', base: 9 },
      { name: 'Nyokabi U.', landmark: 'Plot 14, near the borehole', base: 11 },
    ],
  },
];

const H = 3_600_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** Receipts for seeded statement payments: ten upper-case letters and digits, unique. */
const receiptOf = (n: number): string => `SM${n.toString(36).toUpperCase().padStart(8, '0')}`;

type Plan = 'full' | 'partial' | 'none';

/** What each household did with each bill (oldest first). Everything not listed pays in full. */
const PLANS: Record<string, Plan[]> = {
  'KJ-0106': ['none', 'none', 'none'],
  'KJ-0205': ['partial', 'none', 'none'],
  'KJ-0207': ['none', 'none', 'none'],
  'KJ-0306': ['none', 'none', 'none'],
  'KJ-0103': ['full', 'full', 'none'],
  'KJ-0208': ['full', 'full', 'none'],
  'KJ-0102': ['full', 'full', 'none'],
  'KJ-0302': ['full', 'full', 'none'],
  'KJ-0308': ['full', 'partial', 'none'],
};

export async function seedDemo(ctx: Ctx, clock: TimeControl): Promise<void> {
  const base = clock.now();
  const M = periodOf(base);
  const P1 = prevPeriod(M);
  const P2 = prevPeriod(P1);
  const P3 = prevPeriod(P2);
  const at = (period: string, day: number, hour: number) =>
    startOfNairobiDate(`${period}-${pad(day)}`) + hour * H;
  // Time only moves forward while seeding, and never past the real now.
  let last = 0;
  const go = (ms: number) => {
    last = Math.max(last, Math.min(ms, base));
    clock.travelTo(last);
  };

  ensureSchema(ctx.db);
  go(at(P3, 2, 9));

  // ---- people and structure ------------------------------------------------------------------------------------
  const actors = {} as Record<Role, Actor>;
  for (const a of DEMO_ACCOUNTS) {
    const id = await createUser(ctx, {
      username: a.username,
      displayName: a.displayName,
      role: a.role,
      pin: a.pin,
    });
    actors[a.role] = { kind: 'staff', id, name: a.displayName, role: a.role };
  }
  const { reader, treasurer, manager } = actors;
  ctx.db.run(`INSERT INTO scheme (id, name) VALUES (1, ?)`, SCHEME_NAME);
  for (const z of ['Upper Kijito', 'Market Road', 'Riverside'])
    ctx.db.run('INSERT INTO zones (name) VALUES (?)', z);
  ROUTES.forEach((r) => ctx.db.run('INSERT INTO routes (name, zone_id) VALUES (?, ?)', r.name, r.zone));
  ctx.db.run(`INSERT INTO periods (period, status, opened_at) VALUES (?, 'open', ?)`, P3, clock.now());
  // The sample tariff is invented. It is not a regulator-approved tariff.
  setup.setTariff(ctx, manager, {
    name: 'Sample tariff (invented)',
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
  });

  // Customers: account numbers KJ-0101 .. KJ-0308 are issued by the service, in route order.
  interface Held {
    id: number;
    account: string;
    base: number;
    idx: number;
    cum: number;
    actorC: Actor;
  }
  const held: Held[] = [];
  let sourceMeter = 5_000;
  let idx = 0;
  for (const [ri, r] of ROUTES.entries()) {
    for (const [si, p] of r.people.entries()) {
      const opening = 100 + ri * 500 + si * 40;
      const meterNo = `MW-${40000 + ri * 100 + si * 7 + 11}`;
      const phone = `0700000${ri + 1}${pad(si + 1)}`;
      const res = setup.addCustomer(ctx, treasurer, {
        name: p.name,
        phone,
        routeId: ri + 1,
        landmark: p.landmark,
        meterNo,
        openingReading: opening,
      });
      held.push({
        id: res.connectionId,
        account: res.accountNo,
        base: p.base,
        idx,
        cum: opening,
        actorC: { kind: 'customer', id: res.connectionId, name: p.name },
      });
      idx += 1;
    }
  }
  const by = (account: string) => held.find((h) => h.account === account) as Held;
  ctx.db.run(
    `INSERT INTO production_readings (period, kind, value, produced_m3, entered_by, entered_at) VALUES (?, 'opening', ?, NULL, ?, ?)`,
    P3,
    sourceMeter,
    manager.kind === 'staff' ? manager.id : 0,
    clock.now(),
  );

  /** Monthly use of a household in month k (0 = oldest): a stable pattern around its base. */
  const useOf = (h: Held, k: number): number => Math.max(1, h.base + ((h.idx * 7 + k * 3) % 5) - 2);

  const bills: Record<string, Record<string, number>> = {};
  let receiptSeq = 100;
  let promptSeq = 0;

  const pay = (h: Held, amount: number, when: number, prompt: boolean, receipt?: string) => {
    go(when);
    const n = (receiptSeq += 1);
    recordPayment(ctx, SYSTEM, {
      channel: prompt ? 'prompt' : 'paybill',
      provider: prompt ? 'gateway_mock' : 'statement',
      amount,
      externalId: prompt ? `pay_seed_${String((promptSeq += 1)).padStart(6, '0')}` : null,
      mpesaReceipt: receipt ?? (prompt ? `MOCK${String(n).padStart(6, '0')}` : receiptOf(n)),
      payerMasked: `2547****${String(h.idx + 100).slice(-3)}`,
      accountRef: h.account,
      connectionId: h.id,
      requestId: null,
      importId: null,
      receivedAt: clock.now(),
      note: null,
    });
  };

  /** Payments for the bills of `billPeriod`, booked in the month after it (and never later than now). */
  const payBills = (billPeriod: string, planIndex: number, inPeriod: string) => {
    held.forEach((h) => {
      const total = bills[billPeriod]?.[h.account];
      if (!total) return;
      const plan = (PLANS[h.account]?.[planIndex] ?? 'full') as Plan;
      if (plan === 'none') return;
      const amount = plan === 'partial' ? Math.max(100, Math.round((total * 0.6) / 10) * 10) : total;
      const startOfMonth = at(inPeriod, 1, 8);
      const span = Math.max(H, Math.min(at(inPeriod, 19, 17), base) - startOfMonth);
      const when = startOfMonth + Math.floor((span * (((h.idx * 5) % 17) + 1)) / 18);
      pay(
        h,
        amount,
        when,
        h.idx % 4 === 0,
        h.account === 'KJ-0104' && planIndex === 2 ? SAMPLE_KNOWN_PROMPT_RECEIPT : undefined,
      );
    });
  };

  // ---- three closed months ----------------------------------------------------------------------------------------
  const closedMonths = [P3, P2, P1];
  for (const [k, P] of closedMonths.entries()) {
    if (k > 0) payBills(closedMonths[k - 1] as string, k - 1, P);

    if (P === P1) {
      // A leak under a yard, reported by the customer and fixed the same day.
      go(at(P, 22, 10));
      const fault = reportFaultAsCustomer(ctx, by('KJ-0208').actorC, {
        kind: 'leak',
        description: 'Water is coming up near the tap in the yard.',
      });
      go(at(P, 22, 16));
      resolveFault(ctx, treasurer, fault.id, 'Pipe repaired by the plumber; checked the next day.');
      // Two households that never paid are disconnected by the manager, with the reconnection fee as a visible charge.
      go(at(P, 24, 10));
      approveDisconnection(
        ctx,
        manager,
        by('KJ-0207').id,
        'Two bills unpaid; reminders given by the committee.',
      );
      approveDisconnection(ctx, manager, by('KJ-0306').id, 'Two bills unpaid; no answer to reminders.');
      // A waiver the manager approved, asked for by the treasurer.
      go(at(P, 24, 14));
      const waiver = requestAdjustment(ctx, treasurer, {
        connectionId: by('KJ-0202').id,
        direction: 'credit',
        kind: 'correction',
        amount: 100,
        reason: 'Water office error on the previous bill',
      });
      decideAdjustment(ctx, manager, waiver.id, 'approve', 'Checked against the previous bill.');
    }

    // The meter round: every household that is connected is read by the reader on the 25th.
    go(at(P, 25, 9));
    let produced = 0;
    for (const r of ROUTES.keys()) {
      const round = roundView(ctx, reader, r + 1);
      for (const line of round.meters) {
        if (line.disconnected) continue;
        const h = held.find((x) => x.id === line.connectionId) as Held;
        go(at(P, 25, 9) + h.idx * 4 * 60_000);
        let use = useOf(h, k);
        const account = h.account;
        if (account === 'KJ-0208' && P === P1) use = h.base * 4; // a leak under the yard
        h.cum += use;
        produced += use;
        if (account === 'KJ-0204' && P === P2) {
          // The meter was buried under a pile of soil: estimated, and trued up at the next real reading.
          recordEstimate(ctx, reader, {
            meterId: line.meterId,
            reason: 'meter_buried',
            note: 'Soil over the meter box',
          });
          continue;
        }
        if (account === 'KJ-0302' && P === P1) {
          // The meter stopped and was replaced half way through the month.
          const half = Math.floor(use / 2);
          const rep = replaceMeter(ctx, reader, {
            meterId: line.meterId,
            finalReading: h.cum - use + half,
            newMeterNo: 'MW-30221',
            openingReading: 12,
            reason: 'Old meter stopped turning; replaced by the plumber',
          });
          recordReading(ctx, reader, { meterId: rep.newMeterId, value: 12 + (use - half) });
          h.cum = 12 + (use - half);
          continue;
        }
        recordReading(ctx, reader, { meterId: line.meterId, value: h.cum });
      }
    }
    // The source meter at the borehole: about 40 % more water goes in than is billed.
    const ratio = [1.38, 1.42, 1.36][k] as number;
    sourceMeter += Math.round(produced * ratio);
    recordProduction(ctx, reader, { value: sourceMeter });
    for (const r of ROUTES.keys()) submitRound(ctx, reader, r + 1);

    // The treasurer looks at everything the review list asks about.
    go(at(P, 26, 10));
    for (const item of reviewQueue(ctx, treasurer).items.filter((i) => !i.reviewed)) {
      const note =
        item.accountNo === 'KJ-0208'
          ? 'Customer reported a leak under the yard; plumber called, fault logged.'
          : item.kind === 'estimate'
            ? 'Soil over the meter; the reader will dig it out next month.'
            : item.kind === 'final'
              ? 'Plumber confirmed the old meter had stopped.'
              : 'Checked with the reader.';
      reviewReading(ctx, treasurer, item.readingId, note);
    }
    go(at(P, 27, 10));
    runBills(ctx, treasurer);
    bills[P] = Object.fromEntries(
      ctx.db
        .all<{ account_no: string; total: number }>(
          'SELECT c.account_no, b.total FROM bills b JOIN connections c ON c.id = b.connection_id WHERE b.period = ?',
          P,
        )
        .map((b) => [b.account_no, b.total]),
    );
    go(at(P, 28, 17));
    closePeriod(ctx, manager);
  }

  // ---- the open month -----------------------------------------------------------------------------------------------
  payBills(P1, 2, M);
  // The household that was disconnected and then paid everything, fee included: it waits for a person to reconnect it.
  pay(by('KJ-0207'), balanceOf(ctx, by('KJ-0207').id).balance, Math.min(base, at(M, 3, 11)), false);

  const nowish = (hoursAgo: number) => Math.max(at(M, 1, 8), base - hoursAgo * H);
  go(nowish(5));
  let producedM = held.filter((h) => h.account.startsWith('KJ-01')).reduce((n, h) => n + useOf(h, 3), 0);
  for (const r of [1, 2]) {
    const round = roundView(ctx, reader, r + 1);
    for (const line of round.meters) {
      if (line.disconnected) continue;
      const h = held.find((x) => x.id === line.connectionId) as Held;
      let use = useOf(h, 3);
      if (h.account === 'KJ-0203') use = h.base * 4; // flagged as high use
      if (h.account === 'KJ-0305') {
        recordEstimate(ctx, reader, {
          meterId: line.meterId,
          reason: 'no_access',
          note: 'Gate locked, nobody home',
        });
        continue;
      }
      if (h.account === 'KJ-0304') use = 0; // flagged as no use
      h.cum += use;
      producedM += use;
      recordReading(ctx, reader, { meterId: line.meterId, value: h.cum });
    }
  }
  // Allow for the one very high reading the guided path adds, so the figure lands near 30 % when it is followed.
  sourceMeter += Math.round((producedM + 50) * 1.41);
  recordProduction(ctx, reader, { value: sourceMeter });
  for (const r of [1, 2]) submitRound(ctx, reader, r + 1);

  // Open items for the other roles to find: a burst pipe, a pending credit, a question about a bill.
  go(nowish(4));
  reportFault(ctx, reader, {
    kind: 'burst',
    zoneId: 3,
    description: 'Pipe burst near the footbridge; water is flowing onto the road.',
  });
  go(nowish(3));
  reportFaultAsCustomer(ctx, by('KJ-0101').actorC, {
    kind: 'no_water',
    description: 'No water since yesterday morning at plot 4.',
  });
  go(nowish(2));
  const lastBill = ctx.db.one<{ id: number }>(
    'SELECT id FROM bills WHERE connection_id = ? AND period = ?',
    by('KJ-0204').id,
    P1,
  );
  requestAdjustment(ctx, treasurer, {
    connectionId: by('KJ-0204').id,
    ...(lastBill ? { billId: lastBill.id } : {}),
    direction: 'credit',
    kind: 'dispute',
    amount: 150,
    reason: 'Estimate for the buried meter was higher than the real use',
  });
  const leakBill = ctx.db.one<{ id: number }>(
    'SELECT id FROM bills WHERE connection_id = ? AND period = ?',
    by('KJ-0208').id,
    P1,
  );
  if (leakBill) {
    openDisputeAsCustomer(ctx, by('KJ-0208').actorC, {
      billId: leakBill.id,
      note: 'My use was very high because of the leak that was fixed. Please look at the bill again.',
    });
  }
  clock.travelTo(base);
}
