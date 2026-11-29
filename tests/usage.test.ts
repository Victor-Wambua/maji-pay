import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import {
  assessReading,
  averageUse,
  estimateUse,
  RULES,
  settleUse,
  START,
  type PeriodRecord,
  type TrueUpState,
} from '../src/domain/usage.ts';
import { roundHalfUp, tenthsOfPercent } from '../src/shared/money.ts';

const base = { previous: 100, recentUses: [10, 12, 8], periodsCovered: 1, previousWasEstimate: false };

describe('assessReading', () => {
  test('a normal reading gives the use and no flags', () => {
    assert.deepEqual(assessReading({ ...base, value: 110 }), { ok: true, use: 10, flags: [] });
  });

  test('a reading lower than the previous one is refused, with the previous reading to show', () => {
    assert.deepEqual(assessReading({ ...base, value: 99 }), {
      ok: false,
      reason: 'lower_than_previous',
      previous: 100,
    });
  });

  test('equal to the previous is zero use', () => {
    const r = assessReading({ ...base, value: 100 });
    assert.ok(r.ok && r.use === 0);
  });

  test('not a whole number, negative, or past the meter digits is refused', () => {
    for (const v of [1.5, Number.NaN, '12', null, undefined]) {
      assert.equal((assessReading({ ...base, value: v }) as { reason: string }).reason, 'not_whole');
    }
    assert.equal((assessReading({ ...base, value: -4 }) as { reason: string }).reason, 'out_of_range');
    assert.equal(
      (assessReading({ ...base, value: RULES.maxReading + 1 }) as { reason: string }).reason,
      'out_of_range',
    );
  });

  test('a jump of more than 10,000 m3 is a typing mistake', () => {
    assert.equal(
      (assessReading({ ...base, value: 100 + RULES.maxUse + 1 }) as { reason: string }).reason,
      'too_much',
    );
  });

  test('high use is flagged only above three times the average and above the floor', () => {
    // average of 10, 12, 8 is 10: 3 x 10 = 30, so 30 is fine and 31 is flagged
    assert.deepEqual((assessReading({ ...base, value: 130 }) as { flags: string[] }).flags, []);
    assert.deepEqual((assessReading({ ...base, value: 131 }) as { flags: string[] }).flags, ['high_use']);
    // a small customer going from 2 to 7 is not a leak alert (below the floor of 10)
    const small = assessReading({ ...base, recentUses: [2, 2, 2], value: 107 });
    assert.ok(small.ok && small.flags.length === 0);
  });

  test('use after an estimated month is judged against the months it covers', () => {
    const r = assessReading({ ...base, periodsCovered: 2, value: 150 }); // 50 over two months, limit 60
    assert.ok(r.ok && !r.flags.includes('high_use'));
    const s = assessReading({ ...base, periodsCovered: 1, value: 150 });
    assert.ok(s.ok && s.flags.includes('high_use'));
  });

  test('zero use is flagged for a customer who normally uses water; not for one who normally uses none', () => {
    assert.deepEqual((assessReading({ ...base, value: 100 }) as { flags: string[] }).flags, ['zero_use']);
    assert.deepEqual(
      (assessReading({ ...base, recentUses: [0, 1, 0], value: 100 }) as { flags: string[] }).flags,
      [],
    );
  });

  test('a first reading with no history has no flags', () => {
    assert.deepEqual(assessReading({ ...base, previous: null, recentUses: [], value: 500 }), {
      ok: true,
      use: 0,
      flags: [],
    });
  });

  test('two estimates in a row raise a flag', () => {
    const r = assessReading({ ...base, value: 110, previousWasEstimate: true });
    assert.ok(r.ok && r.flags.includes('consecutive_estimates'));
  });

  test('property: use is never negative and equals value minus previous', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (prev, value) => {
          const r = assessReading({ ...base, previous: prev, value });
          if (r.ok) assert.equal(r.use, value - prev);
          else assert.ok(value < prev || value - prev > RULES.maxUse);
        },
      ),
    );
  });
});

describe('estimates', () => {
  test('the estimate is the average of the latest three real uses, rounded half up', () => {
    assert.equal(estimateUse([10, 12, 8, 100]), 10);
    assert.equal(estimateUse([5, 6]), 6); // 5.5 rounds up
    assert.equal(estimateUse([7]), 7);
    assert.equal(estimateUse([]), null);
    assert.equal(averageUse([0, 0, 1]), 0); // a third rounds down
  });

  test('property: the estimate lies between the smallest and the largest recent use', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 200 }), { minLength: 1, maxLength: 3 }), (uses) => {
        const e = estimateUse(uses) as number;
        assert.ok(e >= Math.min(...uses) && e <= Math.max(...uses));
      }),
    );
  });
});

describe('roundHalfUp: the only rounding in the product', () => {
  test('examples', () => {
    assert.equal(roundHalfUp(1, 2), 1);
    assert.equal(roundHalfUp(1, 3), 0);
    assert.equal(roundHalfUp(2, 3), 1);
    assert.equal(roundHalfUp(5, 10), 1);
    assert.equal(roundHalfUp(0, 7), 0);
    assert.equal(tenthsOfPercent(243, 1000), 243);
    assert.equal(tenthsOfPercent(5, 0), 0);
    assert.equal(tenthsOfPercent(-5, 100), 0);
  });
  test('property: within half of the exact quotient, and exact when divisible', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000 }), fc.integer({ min: 1, max: 5_000 }), (n, d) => {
        const r = roundHalfUp(n, d);
        assert.ok(Math.abs(r - n / d) <= 0.5 + 1e-9);
        if (n % d === 0) assert.equal(r, n / d);
      }),
    );
  });
  test('refuses negatives, fractions and a zero divisor', () => {
    assert.throws(() => roundHalfUp(-1, 2), RangeError);
    assert.throws(() => roundHalfUp(1, 0), RangeError);
    assert.throws(() => roundHalfUp(1.5, 2), RangeError);
  });
});

describe('settleUse: estimates are trued up by volume (every cubic metre billed once)', () => {
  const real = (use: number): PeriodRecord => ({ kind: 'real', use });
  const est = (use: number): PeriodRecord => ({ kind: 'estimate', use });

  test('an estimate that was too low is made up at the next real reading', () => {
    // two months estimated at 10 each (20 billed); the meter then shows 36 since the last real reading
    const a = settleUse(START, est(10));
    const b = settleUse(a.state, est(10));
    const c = settleUse(b.state, real(36));
    assert.equal(c.bill, 16);
    assert.deepEqual(c.state, START);
  });

  test('an estimate that was too high leaves a credit in cubic metres, used against the next real use', () => {
    const a = settleUse(START, est(20));
    const b = settleUse(a.state, real(12)); // 12 used, 20 already billed
    assert.equal(b.bill, 0);
    assert.equal(b.state.credit, 8);
    const c = settleUse(b.state, real(10)); // next month: 10 used, 8 already paid for
    assert.equal(c.bill, 2);
    assert.equal(c.state.credit, 0);
  });

  test('with no estimates a real reading bills exactly the meter movement', () => {
    assert.equal(settleUse(START, real(7)).bill, 7);
  });

  test('property: billed use minus remaining credit equals the meter movement (no water billed twice or lost)', () => {
    // a month is either an estimate (any size) or a real reading; the meter's movement is split between real readings
    const stepArb = fc.record({
      estimate: fc.integer({ min: 0, max: 30 }),
      estimateMonths: fc.integer({ min: 0, max: 3 }),
      realUse: fc.integer({ min: 0, max: 60 }),
    });
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 8 }), (steps) => {
        let state: TrueUpState = START;
        let billed = 0;
        let movement = 0;
        for (const s of steps) {
          for (let i = 0; i < s.estimateMonths; i++) {
            const r = settleUse(state, est(s.estimate));
            billed += r.bill;
            state = r.state;
          }
          const r = settleUse(state, real(s.realUse));
          billed += r.bill;
          state = r.state;
          movement += s.realUse;
        }
        assert.equal(billed - state.credit, movement);
        assert.equal(state.estimatedSinceReal, 0);
        assert.ok(state.credit >= 0);
      }),
    );
  });

  test('property: a bill is never negative', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        (e, c, u) => {
          const r = settleUse({ estimatedSinceReal: e, credit: c }, real(u));
          assert.ok(r.bill >= 0 && r.state.credit >= 0);
        },
      ),
    );
  });
});
