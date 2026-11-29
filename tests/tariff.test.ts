import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import { bandLabel, computeCharge, LIMITS, validateTariff, type Tariff } from '../src/domain/tariff.ts';

/** The sample tariff: standing 120, first 6 m3 at 40, 7 to 20 at 80, above 20 at 130. Invented. */
const SAMPLE: Tariff = {
  standing: 120,
  bands: [
    { upTo: 6, rate: 40 },
    { upTo: 20, rate: 80 },
    { upTo: null, rate: 130 },
  ],
};

/** Any valid tariff: 1 to 4 bands, strictly increasing limits, whole rates. */
const tariffArb: fc.Arbitrary<Tariff> = fc
  .tuple(
    fc.integer({ min: 0, max: 2_000 }),
    fc
      .uniqueArray(fc.integer({ min: 1, max: 200 }), { minLength: 0, maxLength: 3 })
      .map((a) => a.sort((x, y) => x - y)),
    fc.array(fc.integer({ min: 0, max: LIMITS.maxRate }), { minLength: 4, maxLength: 4 }),
  )
  .map(([standing, limits, rates]) => ({
    standing,
    bands: [
      ...limits.map((upTo, i) => ({ upTo, rate: rates[i] as number })),
      { upTo: null, rate: rates[limits.length] as number },
    ],
  }));

const useArb = fc.integer({ min: 0, max: 400 });

describe('computeCharge: worked examples (the sample tariff)', () => {
  const cases: [number, number][] = [
    [0, 120], // standing only
    [1, 160],
    [6, 360], // the top of band 1
    [7, 440], // the first metre of band 2
    [8, 520],
    [20, 1_480], // the top of band 2
    [21, 1_610], // the first metre of band 3
    [25, 2_130],
  ];
  for (const [use, total] of cases) {
    test(`${use} m3 costs KES ${total}`, () => assert.equal(computeCharge(SAMPLE, use).total, total));
  }

  test('lines name only the bands touched, with the metres in each', () => {
    const c = computeCharge(SAMPLE, 25);
    assert.deepEqual(
      c.lines.map((l) => [l.seq, l.m3, l.rate, l.amount]),
      [
        [1, 6, 40, 240],
        [2, 14, 80, 1_120],
        [3, 5, 130, 650],
      ],
    );
    assert.equal(computeCharge(SAMPLE, 0).lines.length, 0);
    assert.equal(computeCharge(SAMPLE, 3).lines.length, 1);
  });

  test('labels read as a customer would say them', () => {
    const c = computeCharge(SAMPLE, 25);
    assert.deepEqual(c.lines.map(bandLabel), ['First 6 m³', '7 to 20 m³', 'Above 20 m³']);
  });
});

describe('computeCharge: properties', () => {
  test('use is never negative, so no charge is below the standing charge', () => {
    fc.assert(
      fc.property(tariffArb, useArb, (t, use) => {
        const c = computeCharge(t, use);
        assert.ok(c.total >= t.standing);
        for (const l of c.lines) assert.ok(l.m3 > 0 && l.amount >= 0);
      }),
    );
  });

  test('a negative or fractional use is refused', () => {
    for (const bad of [-1, 0.5, Number.NaN, Infinity, LIMITS.maxUse + 1]) {
      assert.throws(() => computeCharge(SAMPLE, bad), RangeError);
    }
  });

  test('the total is monotone: more water never costs less', () => {
    fc.assert(
      fc.property(tariffArb, useArb, useArb, (t, a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        assert.ok(computeCharge(t, lo).total <= computeCharge(t, hi).total);
      }),
    );
  });

  test('the total equals the standing charge plus the sum of the band lines', () => {
    fc.assert(
      fc.property(tariffArb, useArb, (t, use) => {
        const c = computeCharge(t, use);
        assert.equal(c.total, t.standing + c.lines.reduce((n, l) => n + l.amount, 0));
        for (const l of c.lines) assert.equal(l.amount, l.m3 * l.rate);
      }),
    );
  });

  test('band metres add up to the use: nothing is dropped and nothing is counted twice', () => {
    fc.assert(
      fc.property(tariffArb, useArb, (t, use) => {
        const c = computeCharge(t, use);
        assert.equal(
          c.lines.reduce((n, l) => n + l.m3, 0),
          use,
        );
      }),
    );
  });

  test('boundaries are continuous: one more cubic metre costs exactly the rate of the band it falls in', () => {
    fc.assert(
      fc.property(tariffArb, fc.integer({ min: 0, max: 399 }), (t, use) => {
        const next = use + 1;
        const band = t.bands.find((b) => b.upTo === null || next <= b.upTo) as { rate: number };
        assert.equal(computeCharge(t, next).total - computeCharge(t, use).total, band.rate);
      }),
    );
  });

  test('every amount is a whole number of shillings, whatever the tariff', () => {
    fc.assert(
      fc.property(tariffArb, useArb, (t, use) => {
        const c = computeCharge(t, use);
        assert.ok(Number.isSafeInteger(c.total));
        for (const l of c.lines) assert.ok(Number.isSafeInteger(l.amount));
      }),
    );
  });

  test('the largest bill the limits allow stays inside the database amount check', () => {
    const worst: Tariff = { standing: LIMITS.maxStanding, bands: [{ upTo: null, rate: LIMITS.maxRate }] };
    assert.ok(computeCharge(worst, LIMITS.maxUse).total <= LIMITS.maxBill);
  });
});

describe('validateTariff: a gap or an overlap cannot be stored', () => {
  test('the sample is valid', () => assert.deepEqual(validateTariff(SAMPLE), []));

  const bad: [string, Tariff, RegExp][] = [
    [
      'bands out of order',
      {
        standing: 0,
        bands: [
          { upTo: 20, rate: 1 },
          { upTo: 6, rate: 1 },
          { upTo: null, rate: 1 },
        ],
      },
      /Band 2.*above 20/,
    ],
    [
      'a repeated limit (an overlap)',
      {
        standing: 0,
        bands: [
          { upTo: 6, rate: 1 },
          { upTo: 6, rate: 1 },
          { upTo: null, rate: 1 },
        ],
      },
      /Band 2/,
    ],
    [
      'no open last band',
      {
        standing: 0,
        bands: [
          { upTo: 6, rate: 1 },
          { upTo: 20, rate: 1 },
        ],
      },
      /last band/,
    ],
    [
      'an open band in the middle',
      {
        standing: 0,
        bands: [
          { upTo: null, rate: 1 },
          { upTo: null, rate: 1 },
        ],
      },
      /not the last/,
    ],
    [
      'a fractional limit',
      {
        standing: 0,
        bands: [
          { upTo: 6.5, rate: 1 },
          { upTo: null, rate: 1 },
        ],
      },
      /Band 1/,
    ],
    ['a negative rate', { standing: 0, bands: [{ upTo: null, rate: -1 }] }, /rate/],
    ['a fractional rate', { standing: 0, bands: [{ upTo: null, rate: 2.5 }] }, /whole number/],
    ['a negative standing charge', { standing: -5, bands: [{ upTo: null, rate: 1 }] }, /standing/],
    ['no bands', { standing: 0, bands: [] }, /1 to 6 bands/],
    [
      'too many bands',
      {
        standing: 0,
        bands: Array.from({ length: 7 }, (_, i) => ({ upTo: i === 6 ? null : i + 1, rate: 1 })),
      },
      /1 to 6 bands/,
    ],
  ];
  for (const [name, t, re] of bad) {
    test(`refuses ${name}`, () => {
      const problems = validateTariff(t);
      assert.ok(problems.length > 0 && problems.some((p) => re.test(p)), problems.join(' | '));
      assert.throws(() => computeCharge(t, 5), RangeError);
    });
  }
});
