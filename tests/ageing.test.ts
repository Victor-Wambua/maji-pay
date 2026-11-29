import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import { ageBalance, bucketOf, overduePastGrace, type Charged } from '../src/domain/ageing.ts';
import { nonRevenueWater } from '../src/domain/water.ts';
import { addDays } from '../src/shared/time.ts';

const TODAY = '2026-11-28';
const charge = (id: string, daysAgoDue: number, amount: number): Charged => ({
  id,
  dueOn: addDays(TODAY, -daysAgoDue),
  amount,
});

describe('ageBalance', () => {
  test('payments settle the oldest charge first and the rest is bucketed by days overdue', () => {
    const a = ageBalance(
      [charge('c', 5, 500), charge('a', 70, 400), charge('b', 40, 300), charge('d', -3, 200)],
      500,
      TODAY,
    );
    assert.deepEqual(a.buckets, { notDue: 200, d1to30: 500, d31to60: 200, d61to90: 0, over90: 0 });
    assert.equal(a.owed, 900);
    assert.equal(a.credit, 0);
    assert.deepEqual(
      a.items.map((i) => [i.id, i.remaining]),
      [
        ['a', 0],
        ['b', 200],
        ['c', 500],
        ['d', 200],
      ],
    );
  });

  test('money beyond what is owed is a credit', () => {
    const a = ageBalance([charge('a', 10, 300)], 1000, TODAY);
    assert.equal(a.owed, 0);
    assert.equal(a.credit, 700);
  });

  test('bucket edges: 0, 1, 30, 31, 60, 61, 90, 91 days', () => {
    const expect: [number, string][] = [
      [0, 'notDue'],
      [1, 'd1to30'],
      [30, 'd1to30'],
      [31, 'd31to60'],
      [60, 'd31to60'],
      [61, 'd61to90'],
      [90, 'd61to90'],
      [91, 'over90'],
      [-5, 'notDue'],
    ];
    for (const [d, b] of expect) assert.equal(bucketOf(d), b);
  });

  test('property: buckets add up to what is owed, and owed plus credit-used equals charged', () => {
    const chargesArb = fc.array(
      fc.record({
        id: fc.uuid(),
        ago: fc.integer({ min: -20, max: 200 }),
        amount: fc.integer({ min: 1, max: 5000 }),
      }),
      { maxLength: 12 },
    );
    fc.assert(
      fc.property(chargesArb, fc.integer({ min: 0, max: 40_000 }), (cs, credits) => {
        const a = ageBalance(
          cs.map((c) => charge(c.id, c.ago, c.amount)),
          credits,
          TODAY,
        );
        const charged = cs.reduce((n, c) => n + c.amount, 0);
        const b = a.buckets;
        assert.equal(b.notDue + b.d1to30 + b.d31to60 + b.d61to90 + b.over90, a.owed);
        assert.equal(a.owed, Math.max(0, charged - credits));
        assert.equal(a.credit, Math.max(0, credits - charged));
        for (const i of a.items) assert.ok(i.remaining >= 0 && i.remaining <= i.amount);
      }),
    );
  });

  test('property: more money in never increases what is owed in any bucket', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.uuid(),
            ago: fc.integer({ min: -20, max: 200 }),
            amount: fc.integer({ min: 1, max: 5000 }),
          }),
          { maxLength: 10 },
        ),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        (cs, credits, more) => {
          const cl = cs.map((c) => charge(c.id, c.ago, c.amount));
          const a = ageBalance(cl, credits, TODAY).buckets;
          const b = ageBalance(cl, credits + more, TODAY).buckets;
          for (const k of Object.keys(a) as (keyof typeof a)[]) assert.ok(b[k] <= a[k]);
        },
      ),
    );
  });
});

describe('overduePastGrace', () => {
  const rule = { graceDays: 7, threshold: 500 };
  test('only unpaid amounts past the grace days count, and the threshold decides who is listed', () => {
    const a = ageBalance([charge('a', 20, 450), charge('b', 5, 900)], 0, TODAY);
    assert.deepEqual(overduePastGrace(a, rule), { amount: 450, listed: false });
    const b = ageBalance([charge('a', 20, 450), charge('b', 8, 100)], 0, TODAY);
    assert.deepEqual(overduePastGrace(b, rule), { amount: 550, listed: true });
    const exact = ageBalance([charge('a', 8, 500)], 0, TODAY);
    assert.equal(overduePastGrace(exact, rule).listed, true);
    assert.equal(overduePastGrace(ageBalance([charge('a', 7, 900)], 0, TODAY), rule).listed, false);
    assert.equal(overduePastGrace(ageBalance([charge('a', 30, 900)], 900, TODAY), rule).listed, false);
  });
});

describe('nonRevenueWater', () => {
  test('produced minus billed, as a number and as tenths of a percent', () => {
    const n = nonRevenueWater(1000, 757, 40);
    assert.equal(n.lossM3, 243);
    assert.equal(n.lossTenths, 243);
    assert.equal(n.estimatedM3, 40);
    assert.match(n.caveat, /estimated bills/);
  });
  test('billed above produced is a negative loss and no percentage: the source meter needs checking', () => {
    const n = nonRevenueWater(500, 520, 0);
    assert.equal(n.lossM3, -20);
    assert.equal(n.lossTenths, 0);
  });
  test('nothing produced gives zero, not a division error', () => {
    assert.equal(nonRevenueWater(0, 0, 0).lossTenths, 0);
  });
  test('property: loss plus billed equals produced; the percentage is within 0 to 100 when billed is within produced', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), fc.integer({ min: 0, max: 100_000 }), (p, b) => {
        const n = nonRevenueWater(p, Math.min(b, p), 0);
        assert.equal(n.lossM3 + n.billedM3, p);
        assert.ok(n.lossTenths >= 0 && n.lossTenths <= 1000);
      }),
    );
  });
});
