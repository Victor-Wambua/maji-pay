import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/server/context.ts';
import { hashPin, SCRYPT_N } from '../src/server/crypto.ts';
import { login, logout, resolveSession } from '../src/server/services/auth.ts';
import { AppError } from '../src/shared/errors.ts';
import { DAY, fixture } from './helpers.ts';

const rejects = async (p: Promise<unknown>, code: string, re?: RegExp) =>
  assert.rejects(
    p,
    (e: unknown) => e instanceof AppError && e.code === code && (re ? re.test(e.message) : true),
  );

describe('staff sign-in', () => {
  test('a right username and PIN opens a session; the PIN is stored only as a salted hash', async () => {
    const f = await fixture();
    const s = await login(f.ctx, 'treasurer', '123456');
    assert.equal(s.actor.kind === 'staff' && s.actor.role, 'treasurer');
    const row = f.ctx.db.one<{ pin_hash: string; pin_salt: string }>(
      `SELECT pin_hash, pin_salt FROM users WHERE username = 'treasurer'`,
    );
    assert.notEqual(row?.pin_hash, '123456');
    assert.match(row?.pin_salt ?? '', /^[0-9a-f]{32}$/);
    assert.equal(row?.pin_hash, await hashPin('123456', row?.pin_salt as string, f.ctx.cfg.scryptN));
    f.close();
  });

  test('a wrong username and a wrong PIN look the same', async () => {
    const f = await fixture();
    const a = await login(f.ctx, 'nobody', '123456').catch((e: AppError) => e.message);
    const b = await login(f.ctx, 'treasurer', '000000').catch((e: AppError) => e.message);
    assert.equal(a, b);
    f.close();
  });

  test('five wrong PINs lock the account for a minute, then two, and a right PIN is refused while locked', async () => {
    const f = await fixture();
    for (let i = 0; i < 5; i++) await login(f.ctx, 'manager', '999999').catch(() => undefined);
    await rejects(login(f.ctx, 'manager', '123456'), 'locked', /60 seconds|1 minutes|Try again/);
    f.clock.advance(61_000); // the first lock has passed, and nobody has signed in since
    for (let i = 0; i < 5; i++) await login(f.ctx, 'manager', '999999').catch(() => undefined);
    const e = await login(f.ctx, 'manager', '123456').catch((x: AppError) => x);
    assert.equal((e as AppError).retryAfterSec, 120);
    f.close();
  });

  test('a successful sign-in clears the failure count', async () => {
    const f = await fixture();
    for (let i = 0; i < 4; i++) await login(f.ctx, 'reader', '999999').catch(() => undefined);
    await login(f.ctx, 'reader', '123456');
    for (let i = 0; i < 4; i++) await login(f.ctx, 'reader', '999999').catch(() => undefined);
    await login(f.ctx, 'reader', '123456'); // would be locked if the count had carried over
    f.close();
  });

  test('the lock and the audit line are recorded', async () => {
    const f = await fixture();
    for (let i = 0; i < 5; i++) await login(f.ctx, 'viewer', '999999').catch(() => undefined);
    assert.equal(
      f.ctx.db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'login.locked'`)?.n,
      1,
    );
    f.close();
  });

  test('a PIN is six digits and a username is plain', async () => {
    const f = await fixture();
    const { createUser } = await import('../src/server/services/auth.ts');
    await assert.rejects(
      createUser(f.ctx, { username: 'abc', displayName: 'X', role: 'viewer', pin: '12345' }),
      AppError,
    );
    await assert.rejects(
      createUser(f.ctx, { username: 'Has Space', displayName: 'X', role: 'viewer', pin: '123456' }),
      AppError,
    );
    f.close();
  });

  test('the production scrypt parameters are the documented ones', () => {
    assert.equal(SCRYPT_N, 16_384);
    assert.equal(DEFAULT_CONFIG.scryptN, 16_384);
  });
});

describe('sessions', () => {
  test('expire after 30 minutes idle and after 12 hours, and sliding keeps an active one alive', async () => {
    const f = await fixture();
    const s = await login(f.ctx, 'treasurer', '123456');
    f.clock.advance(20 * 60_000);
    assert.ok(resolveSession(f.ctx, s.token, 'staff'));
    f.clock.advance(20 * 60_000); // 40 minutes in, but only 20 idle
    assert.ok(resolveSession(f.ctx, s.token, 'staff'));
    f.clock.advance(31 * 60_000); // 31 idle
    assert.equal(resolveSession(f.ctx, s.token, 'staff'), null);
    const t = await login(f.ctx, 'treasurer', '123456');
    for (let i = 0; i < 13; i++) {
      f.clock.advance(11 * 60_000 * 6);
      resolveSession(f.ctx, t.token, 'staff');
    }
    assert.equal(resolveSession(f.ctx, t.token, 'staff'), null);
    f.close();
    void DAY;
  });

  test('sign-out ends the session on the server; a customer token is not a staff token', async () => {
    const f = await fixture();
    const s = await login(f.ctx, 'treasurer', '123456');
    assert.equal(resolveSession(f.ctx, s.token, 'customer'), null);
    logout(f.ctx, s.token);
    assert.equal(resolveSession(f.ctx, s.token, 'staff'), null);
    f.close();
  });

  test('tokens are stored as hashes, so the table does not hold a usable one', async () => {
    const f = await fixture();
    const s = await login(f.ctx, 'treasurer', '123456');
    const stored = f.ctx.db
      .all<{ token_hash: string }>('SELECT token_hash FROM sessions')
      .map((r) => r.token_hash);
    assert.ok(!stored.includes(s.token));
    assert.match(stored[0] ?? '', /^[0-9a-f]{64}$/);
    f.close();
  });
});
