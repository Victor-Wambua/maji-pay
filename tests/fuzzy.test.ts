import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import { editDistance, normaliseAccount, suggest } from '../src/domain/fuzzy.ts';

const roster = [
  { id: 1, account: '1034' },
  { id: 2, account: '1043' },
  { id: 3, account: '2210' },
  { id: 4, account: '2211' },
  { id: 5, account: '3050' },
];

describe('normaliseAccount', () => {
  test('ignores case, spaces and separators', () => {
    assert.equal(normaliseAccount(' adm/10-34 '), 'KJ1034');
    assert.equal(normaliseAccount(''), '');
  });
});

describe('editDistance', () => {
  test('counts a swap of neighbours as one edit', () => {
    assert.equal(editDistance('1034', '1043'), 1);
    assert.equal(editDistance('1034', '1035'), 1);
    assert.equal(editDistance('1034', '134'), 1);
    assert.equal(editDistance('1034', '10345'), 1);
    assert.equal(editDistance('abc', 'abc'), 0);
  });

  test('property: symmetric, zero only for equal strings, bounded by the longer length', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 8 }), fc.string({ maxLength: 8 }), (a, b) => {
        assert.equal(editDistance(a, b), editDistance(b, a));
        assert.equal(editDistance(a, b) === 0, a === b);
        assert.ok(editDistance(a, b) <= Math.max(a.length, b.length));
      }),
    );
  });
});

describe('suggest', () => {
  test('finds a swapped pair, labels the reason, and marks near-equal candidates ambiguous', () => {
    const [first] = suggest('1043', [{ id: 1, account: '1034' }]);
    assert.equal(first?.reason, 'two_characters_swapped');
    assert.equal(first?.ambiguous, false);
    const ambiguous = suggest('2212', roster);
    assert.equal(ambiguous.length, 2);
    assert.ok(ambiguous.every((s) => s.ambiguous));
  });

  test('labels a missing, an extra and a different character', () => {
    assert.equal(suggest('134', [{ id: 1, account: '1034' }])[0]?.reason, 'missing_character');
    assert.equal(suggest('10345', [{ id: 1, account: '1034' }])[0]?.reason, 'extra_character');
    assert.equal(suggest('1039', [{ id: 1, account: '1034' }])[0]?.reason, 'one_digit_different');
  });

  test('recognises a letter typed for a digit and an account prefix', () => {
    assert.equal(suggest('I034', [{ id: 1, account: '1034' }])[0]?.reason, 'letter_for_digit');
    assert.equal(suggest('KJ1034', [{ id: 1, account: '1034' }])[0]?.reason, 'prefix_or_separator');
  });

  test('two edits are suggested for a long number, never for a short one', () => {
    assert.equal(suggest('1099', [{ id: 1, account: '1034' }])[0]?.reason, 'two_edits');
    assert.deepEqual(
      suggest('12', [
        { id: 1, account: '15' },
        { id: 2, account: '99' },
      ]).map((s) => s.id),
      [1],
    );
    assert.deepEqual(suggest('1', roster), []);
    assert.deepEqual(suggest('99', [{ id: 1, account: '1034' }]), []);
  });

  test('an exact match is not a suggestion, results are ordered and capped', () => {
    assert.deepEqual(suggest('1034', [{ id: 1, account: '1034' }]), []);
    const many = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, account: `100${i}` }));
    const out = suggest('1005', many);
    assert.equal(out.length, 3);
    assert.deepEqual(
      out.map((s) => s.distance),
      [...out.map((s) => s.distance)].sort((a, b) => a - b),
    );
  });

  test('property: never suggests the exact account, never more than three, always within two edits', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[0-9A-Z]{2,6}$/), (typed) => {
        const out = suggest(typed, roster);
        assert.ok(out.length <= 3);
        for (const s of out) {
          assert.notEqual(normaliseAccount(s.account), normaliseAccount(typed));
          assert.ok(s.distance <= 2);
        }
      }),
    );
  });
});
