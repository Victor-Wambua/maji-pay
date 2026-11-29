import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../src/shared/errors.ts';
import { customerOverview, customerStatement } from '../src/server/services/customer.ts';
import {
  dashboard,
  listCustomers,
  customerDetail,
  reminderDrafts,
  tariffWords,
} from '../src/server/services/reports.ts';
import { listFaults, reportFault, resolveFault } from '../src/server/services/faults.ts';
import { listStructure, setTariff } from '../src/server/services/setup.ts';
import { periodFigures, listPeriods } from '../src/server/services/periods.ts';
import { recordProduction } from '../src/server/services/readings.ts';
import { billMonth, closeMonth, customerActor, DAY, fixture, payAccount, SAMPLE_TARIFF } from './helpers.ts';

const USES = { 'KJ-0101': 10, 'KJ-0102': 10, 'KJ-0103': 10, 'KJ-0201': 10 };

describe('the dashboard', () => {
  test('billed, collected, the collection rate and the amount owed add up as written', async () => {
    const f = await fixture();
    billMonth(f, USES); // each 120 + 240 + 320 = 680, 2,720 in all
    closeMonth(f);
    payAccount(f, 'KJ-0101', 680);
    payAccount(f, 'KJ-0102', 340);
    payAccount(f, null, 100); // unidentified: collected, but not in the rate
    const d = dashboard(f.ctx, f.manager);
    assert.equal(d.figures.collected, 1_120);
    assert.equal(d.figures.collectedIdentified, 1_020);
    assert.equal(d.figures.dueBase, 2_720); // owed at the start of the month, nothing billed yet
    assert.equal(d.figures.collectionTenths, 375); // 1,020 of 2,720 is 37.5 %
    assert.equal(d.ageing.owed, 2_720 - 1_020);
    assert.equal(d.ageing.accountsOwing, 3);
    assert.equal(d.ledgerSound, true);
    f.close();
  });

  test('non-revenue water is produced minus billed, as a number and a percentage, with its caveat', async () => {
    const f = await fixture();
    f.ctx.db.run(
      `INSERT INTO production_readings (period, kind, value, entered_by, entered_at) VALUES ('2026-11', 'opening', 1000, 1, 0)`,
    );
    recordProduction(f.ctx, f.reader, { value: 1100 }); // 100 m3 produced
    billMonth(f, { 'KJ-0101': 20, 'KJ-0102': 20, 'KJ-0103': 20, 'KJ-0201': 10 }); // 70 billed
    const d = dashboard(f.ctx, f.manager);
    assert.equal(d.figures.producedM3, 100);
    assert.equal(d.figures.nrw?.lossM3, 30);
    assert.equal(d.figures.nrw?.lossTenths, 300);
    assert.match(d.figures.nrw?.caveat ?? '', /estimated bills/);
    f.close();
  });

  test('without a source reading there is no non-revenue figure, and the close says so', async () => {
    const f = await fixture();
    billMonth(f, USES);
    assert.equal(dashboard(f.ctx, f.manager).figures.nrw, null);
    const { closingSummary } = await import('../src/server/services/periods.ts');
    assert.match(closingSummary(f.ctx, f.manager).warnings.join(' '), /source meter has no reading/);
    f.close();
  });

  test('top consumers, the six-month trend and a past month’s frozen figures', async () => {
    const f = await fixture();
    billMonth(f, { 'KJ-0101': 30, 'KJ-0102': 5, 'KJ-0103': 12, 'KJ-0201': 40 });
    closeMonth(f);
    billMonth(f, USES);
    const d = dashboard(f.ctx, f.manager);
    assert.equal(d.trend.length, 2);
    const past = dashboard(f.ctx, f.manager, '2026-11');
    assert.equal(past.open, false);
    assert.deepEqual(
      past.topConsumers.map((c) => [c.accountNo, c.useM3]),
      [
        ['KJ-0201', 40],
        ['KJ-0101', 30],
        ['KJ-0103', 12],
        ['KJ-0102', 5],
      ],
    );
    assert.equal(listPeriods(f.ctx, f.viewer).length, 2);
    assert.equal(periodFigures(f.ctx, '2026-11').frozen, true);
    assert.throws(() => periodFigures(f.ctx, '2020-01'), AppError);
    f.close();
  });

  test('the viewer sees it, the reader does not; the counts include what needs a person', async () => {
    const f = await fixture();
    billMonth(f, USES);
    assert.equal(dashboard(f.ctx, f.viewer).counts.onDisconnectionList, 0); // not computed for the viewer
    assert.throws(() => dashboard(f.ctx, f.reader), AppError);
    assert.equal(dashboard(f.ctx, f.manager).counts.activeAccounts, 4);
    f.close();
  });
});

describe('customers, a customer’s own account, reminders and the tariff in words', () => {
  test('the staff list filters by text and by owing, and detail carries the statement and usage', async () => {
    const f = await fixture();
    billMonth(f, USES);
    payAccount(f, 'KJ-0101', 680);
    assert.equal(listCustomers(f.ctx, f.treasurer).length, 4);
    assert.deepEqual(
      listCustomers(f.ctx, f.treasurer, { q: 'anna' }).map((c) => c.accountNo),
      ['KJ-0101'],
    );
    assert.deepEqual(
      listCustomers(f.ctx, f.treasurer, { q: 'plot 3' }).map((c) => c.accountNo),
      ['KJ-0103'],
    );
    assert.equal(listCustomers(f.ctx, f.treasurer, { owingOnly: true }).length, 3);
    const d = customerDetail(f.ctx, f.treasurer, f.conn['KJ-0101'] as number);
    assert.equal(d.balance, 0);
    assert.equal(d.statement.length, 2);
    assert.equal(d.usage[0]?.useM3, 10);
    assert.equal(d.status, 'active');
    f.close();
  });

  test('a customer sees only their own account, with the first name, plot, bills, balance, receipts and what is overdue', async () => {
    const f = await fixture();
    billMonth(f, USES);
    payAccount(f, 'KJ-0101', 300);
    f.clock.advance(40 * DAY);
    const o = customerOverview(f.ctx, customerActor(f, 'KJ-0101', 'Anna Test'));
    assert.equal(o.balance, 380);
    assert.equal(o.overdue, 380);
    assert.equal(o.bills[0]?.remaining, 380);
    assert.equal(o.payments[0]?.amount, 300);
    assert.equal(o.account.accountNo, 'KJ-0101');
    assert.equal(customerStatement(f.ctx, customerActor(f, 'KJ-0101')).length, 2);
    assert.throws(() => customerOverview(f.ctx, f.treasurer), AppError);
    f.close();
  });

  test('reminder drafts name the account and the amount overdue, and send nothing', async () => {
    const f = await fixture();
    billMonth(f, USES);
    assert.equal(reminderDrafts(f.ctx, f.treasurer).length, 0);
    f.clock.advance(40 * DAY);
    const r = reminderDrafts(f.ctx, f.treasurer);
    assert.equal(r.length, 4);
    assert.match(r[0]?.text ?? '', /account KJ-0101: KES 680 is overdue/);
    assert.doesNotMatch(JSON.stringify(r), /0700/);
    f.close();
  });

  test('the tariff in words, and the structure with its history', async () => {
    const f = await fixture();
    const w = tariffWords(f.ctx, f.viewer);
    assert.equal(w.standing, 'Standing charge KES 120 a month');
    assert.deepEqual(w.bands, [
      'First 6 m³: KES 40 per m³',
      '7 to 20 m³: KES 80 per m³',
      'Above 20 m³: KES 130 per m³',
    ]);
    assert.match(w.note, /invented/);
    billMonth(f, USES);
    setTariff(f.ctx, f.manager, { ...SAMPLE_TARIFF, name: 'Next year' });
    const s = listStructure(f.ctx, f.manager);
    assert.equal(s.tariffHistory.length, 2);
    assert.equal(s.billedThisMonth, true);
    assert.equal(s.routes[0]?.connections, 3);
    f.close();
  });
});

describe('faults', () => {
  test('a reader reports one by zone, the treasurer resolves it with a note, and a resolved one cannot change', async () => {
    const f = await fixture();
    const r = reportFault(f.ctx, f.reader, {
      kind: 'burst',
      zoneId: 2,
      description: 'Pipe burst by the school',
    });
    assert.equal(listFaults(f.ctx, f.viewer).length, 1);
    assert.equal(listFaults(f.ctx, f.reader)[0]?.zone, 'Zone B');
    assert.throws(() => resolveFault(f.ctx, f.reader, r.id, 'I fixed it'), AppError);
    resolveFault(f.ctx, f.treasurer, r.id, 'Plumber repaired the joint');
    assert.equal(listFaults(f.ctx, f.treasurer).length, 0);
    assert.equal(listFaults(f.ctx, f.treasurer, 'all').length, 1);
    assert.throws(() => resolveFault(f.ctx, f.treasurer, r.id, 'Again'), /already resolved/);
    assert.throws(
      () => f.ctx.db.run(`UPDATE faults SET description = 'changed' WHERE id = ?`, r.id),
      /resolved once/,
    );
    assert.throws(() => resolveFault(f.ctx, f.treasurer, 999, 'Nothing here'), AppError);
    f.close();
  });

  test('a kind, a zone and an account are checked', async () => {
    const f = await fixture();
    assert.throws(
      () => reportFault(f.ctx, f.reader, { kind: 'flood', zoneId: 1, description: 'Water everywhere' }),
      AppError,
    );
    assert.throws(
      () => reportFault(f.ctx, f.reader, { kind: 'leak', zoneId: 99, description: 'Water everywhere' }),
      AppError,
    );
    assert.throws(
      () =>
        reportFault(f.ctx, f.reader, {
          kind: 'leak',
          zoneId: 1,
          accountId: 99,
          description: 'Water everywhere',
        }),
      AppError,
    );
    reportFault(f.ctx, f.reader, {
      kind: 'meter_fault',
      zoneId: 1,
      accountId: f.conn['KJ-0101'] as number,
      description: 'Meter face is cracked',
    });
    f.close();
  });
});
