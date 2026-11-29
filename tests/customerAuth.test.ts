import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AppError } from '../src/shared/errors.ts';
import { customerLogin, resolveSession } from '../src/server/services/auth.ts';
import { eraseCustomer } from '../src/server/services/privacy.ts';
import { fixture } from './helpers.ts';

const SAME = 'We could not match that account number and phone number. Check both and try again.';
const msg = (fn: () => unknown): string => {
  try {
    fn();
    return 'no error';
  } catch (e) {
    return (e as AppError).message;
  }
};

describe('customer sign-in: account number and registered phone', () => {
  test('opens the account whatever the account number’s case or separators and however the phone is written', async () => {
    const f = await fixture();
    for (const [account, phone] of [
      ['KJ-0101', '0700000101'],
      ['kj 0101', '+254 700 000 101'],
      ['kj0101', '254700000101'],
    ] as const) {
      const s = customerLogin(f.ctx, { account, phone });
      assert.equal(s.actor.kind, 'customer');
    }
    f.close();
  });

  test('a wrong phone, a wrong account, an unknown account and a bad format all give the same answer', async () => {
    const f = await fixture();
    assert.equal(
      msg(() => customerLogin(f.ctx, { account: 'KJ-0101', phone: '0700000999' })),
      SAME,
    );
    assert.equal(
      msg(() => customerLogin(f.ctx, { account: 'KJ-0999', phone: '0700000101' })),
      SAME,
    );
    assert.equal(
      msg(() => customerLogin(f.ctx, { account: 'KJ-0101', phone: 'abc' })),
      SAME,
    );
    assert.equal(
      msg(() => customerLogin(f.ctx, { account: '', phone: '' })),
      SAME,
    );
    f.close();
  });

  test('five failures on one account lock it for 15 minutes, even when the client string changes', async () => {
    const f = await fixture();
    for (let i = 0; i < 5; i++) {
      assert.equal(
        msg(() => customerLogin(f.ctx, { account: 'KJ-0101', phone: '0700000999', client: `10.0.0.${i}` })),
        SAME,
      );
    }
    // the right phone from a fresh client is still refused: the account is what is limited
    assert.match(
      msg(() => customerLogin(f.ctx, { account: 'KJ-0101', phone: '0700000101', client: '10.9.9.9' })),
      /Too many tries/,
    );
    // other accounts are not affected
    customerLogin(f.ctx, { account: 'KJ-0102', phone: '0700000102', client: '10.9.9.9' });
    f.clock.advance(16 * 60_000);
    customerLogin(f.ctx, { account: 'KJ-0101', phone: '0700000101', client: '10.9.9.9' });
    f.close();
  });

  test('walking through account numbers from one client is stopped after twenty misses', async () => {
    const f = await fixture();
    for (let i = 0; i < 20; i++)
      msg(() =>
        customerLogin(f.ctx, {
          account: `KJ-09${String(i).padStart(2, '0')}`,
          phone: '0700000101',
          client: 'walker',
        }),
      );
    assert.match(
      msg(() => customerLogin(f.ctx, { account: 'KJ-0102', phone: '0700000102', client: 'walker' })),
      /Too many tries/,
    );
    f.close();
  });

  test('the phone is held only as a keyed hash and a masked copy', async () => {
    const f = await fixture();
    const row = f.ctx.db.one<{ phone_hash: string; phone_masked: string }>(
      `SELECT phone_hash, phone_masked FROM customers LIMIT 1`,
    );
    assert.match(row?.phone_hash ?? '', /^[0-9a-f]{64}$/);
    assert.match(row?.phone_masked ?? '', /^2547\*{4}\d{3}$/);
    assert.doesNotMatch(JSON.stringify(f.ctx.db.all('SELECT * FROM customers')), /0700000101|254700000101/);
    f.close();
  });

  test('sessions are short and a customer token is not a staff token', async () => {
    const f = await fixture();
    const s = customerLogin(f.ctx, { account: 'KJ-0101', phone: '0700000101' });
    assert.equal(resolveSession(f.ctx, s.token, 'staff'), null);
    assert.ok(resolveSession(f.ctx, s.token, 'customer'));
    f.clock.advance(16 * 60_000);
    assert.equal(resolveSession(f.ctx, s.token, 'customer'), null);
    f.close();
  });

  test('an erased customer can no longer sign in, and a live session ends', async () => {
    const f = await fixture();
    const s = customerLogin(f.ctx, { account: 'KJ-0101', phone: '0700000101' });
    eraseCustomer(f.ctx, f.manager, f.conn['KJ-0101'] as number);
    assert.equal(resolveSession(f.ctx, s.token, 'customer'), null);
    assert.equal(
      msg(() => customerLogin(f.ctx, { account: 'KJ-0101', phone: '0700000101' })),
      SAME,
    );
    f.close();
  });
});
