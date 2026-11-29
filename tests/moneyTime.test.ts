import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import {
  assertKes,
  formatKes,
  isKes,
  maskPhone,
  MAX_KES,
  normalisePhone,
  parseAmountInput,
  parseStatementAmount,
} from '../src/shared/money.ts';
import {
  addDays,
  formatDate,
  formatDateString,
  formatDateTime,
  ManualClock,
  nairobiDate,
  parseNairobiDateTime,
  startOfNairobiDate,
  startOfNairobiDay,
  startOfNairobiWeek,
} from '../src/shared/time.ts';

describe('money', () => {
  test('only positive whole shillings within the cap are money', () => {
    for (const bad of [0, -1, 1.5, NaN, Infinity, MAX_KES + 1, '5', null, undefined])
      assert.equal(isKes(bad), false);
    assert.equal(isKes(1), true);
    assert.equal(isKes(MAX_KES), true);
    assert.throws(() => assertKes(2.5, 'amount'), /whole number of shillings/);
    assert.equal(assertKes(40, 'amount'), 40);
  });

  test('amount input accepts digits and thousands commas and nothing that guesses cents', () => {
    assert.equal(parseAmountInput('3,500'), 3500);
    assert.equal(parseAmountInput(' 3500 '), 3500);
    for (const bad of ['', '3500.50', '3,50', '-5', '1e3', 'KES 5', '0', '99999999999']) {
      assert.equal(parseAmountInput(bad), null, bad);
    }
  });

  test('statement amounts allow ".00" but flag real cents', () => {
    assert.equal(parseStatementAmount('3,500.00'), 3500);
    assert.equal(parseStatementAmount('3500'), 3500);
    assert.equal(parseStatementAmount('3500.5'), 'fraction');
    assert.equal(parseStatementAmount('3500.05'), 'fraction');
    assert.equal(parseStatementAmount('abc'), null);
    assert.equal(parseStatementAmount('0'), null);
  });

  test('formatKes groups thousands and normalisePhone accepts the usual Kenyan layouts', () => {
    assert.equal(formatKes(1250), 'KES 1,250');
    assert.equal(formatKes(1_000_000), 'KES 1,000,000');
    for (const p of ['0712000111', '+254712000111', '254712000111', '0712 000 111', '0112000111']) {
      assert.match(normalisePhone(p) ?? '', /^254[17]\d{8}$/);
    }
    for (const p of ['', '12345', '0212000111', '07120001112', 'abc']) assert.equal(normalisePhone(p), null);
    assert.equal(maskPhone('254712000111'), '2547****111');
  });

  test('property: parse(format) round trips for any amount', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_KES }), (n) => {
        assert.equal(parseAmountInput(formatKes(n).replace('KES ', '')), n);
      }),
    );
  });
});

describe('time (Africa/Nairobi, no clock reads)', () => {
  test('day boundaries are at Nairobi midnight, not UTC midnight', () => {
    const justBeforeMidnight = Date.UTC(2026, 10, 28, 20, 59, 59); // 23:59:59 in Nairobi
    const justAfter = Date.UTC(2026, 10, 28, 21, 0, 0); // 00:00:00 on the 29th in Nairobi
    assert.equal(nairobiDate(justBeforeMidnight), '2026-11-28');
    assert.equal(nairobiDate(justAfter), '2026-11-29');
    assert.equal(startOfNairobiDay(justAfter), justAfter);
    assert.equal(startOfNairobiDate('2026-11-29'), justAfter);
  });

  test('weeks start on Monday, Nairobi time', () => {
    const sunday = startOfNairobiDate('2026-11-29');
    assert.equal(nairobiDate(startOfNairobiWeek(sunday + 3_600_000)), '2026-11-23');
    const monday = startOfNairobiDate('2026-11-30');
    assert.equal(startOfNairobiWeek(monday), monday);
  });

  test('addDays, formatting and a movable clock', () => {
    assert.equal(addDays('2026-02-27', 2), '2026-03-01');
    assert.equal(formatDateString('2026-03-10'), '10 Mar 2026');
    assert.equal(formatDate(startOfNairobiDate('2026-03-10')), '10 Mar 2026');
    assert.match(formatDateTime(Date.UTC(2026, 2, 10, 5, 15)), /10 Mar 2026.*08:15/);
    const c = new ManualClock(1000);
    c.advance(500);
    assert.equal(c.now(), 1500);
    c.set(9);
    assert.equal(c.now(), 9);
    assert.throws(() => startOfNairobiDate('nope'), RangeError);
  });

  test('statement times are read as Nairobi time and bad dates are refused', () => {
    assert.equal(parseNairobiDateTime('2026-03-10 08:15'), Date.UTC(2026, 2, 10, 5, 15));
    assert.equal(parseNairobiDateTime('10/03/2026 08:15:30'), Date.UTC(2026, 2, 10, 5, 15, 30));
    assert.equal(parseNairobiDateTime('10-03-2026 8:15'), Date.UTC(2026, 2, 10, 5, 15));
    for (const bad of [
      '',
      'x',
      '2026-02-30 10:00',
      '2026-13-01 10:00',
      '2026-03-10 25:00',
      '2026-03-10 10:61',
    ]) {
      assert.equal(parseNairobiDateTime(bad), null, bad);
    }
  });
});
