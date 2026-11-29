import { normaliseAccount } from '../../domain/fuzzy.ts';
import { AppError } from '../../shared/errors.ts';
import { normalisePhone } from '../../shared/money.ts';
import { audit } from '../audit.ts';
import type { Actor, Ctx, Role } from '../context.ts';
import { hashPin, hmacHex, newSaltHex, newToken, safeEqualHex, sha256Hex } from '../crypto.ts';
import { connectionByAccount } from '../queries.ts';

export interface SessionInfo {
  token: string;
  csrf: string;
  actor: Actor;
}

interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  pin_hash: string;
  pin_salt: string;
  failed_attempts: number;
  lock_level: number;
  locked_until: number;
  active: number;
}

/** Every failure to sign in says the same thing, so a wrong username and a wrong PIN look alike. */
const BAD_LOGIN = 'That username and PIN do not match.';
const MAX_FAILURES = 5;

export async function createUser(
  ctx: Ctx,
  input: { username: string; displayName: string; role: Role; pin: string },
): Promise<number> {
  if (!/^\d{6}$/.test(input.pin)) throw new AppError('validation', 'A PIN is six digits.', { field: 'pin' });
  if (!/^[a-z][a-z0-9._-]{2,23}$/.test(input.username)) {
    throw new AppError('validation', 'A username is 3 to 24 lowercase letters, digits, dots or dashes.', {
      field: 'username',
    });
  }
  const salt = newSaltHex();
  const hash = await hashPin(input.pin, salt, ctx.cfg.scryptN);
  return ctx.db.run(
    'INSERT INTO users (username, display_name, role, pin_hash, pin_salt) VALUES (?, ?, ?, ?, ?)',
    input.username,
    input.displayName,
    input.role,
    hash,
    salt,
  ).lastId;
}

const lockSeconds = (ctx: Ctx, level: number): number => Math.min(3600, ctx.cfg.lockBaseSec * 2 ** level);

function openSession(ctx: Ctx, kind: 'staff' | 'customer', ownerId: number, maxMs: number) {
  const token = newToken();
  const csrf = newToken();
  const now = ctx.clock.now();
  ctx.db.run(
    `INSERT INTO sessions (token_hash, kind, user_id, connection_id, csrf, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    sha256Hex(token),
    kind,
    kind === 'staff' ? ownerId : null,
    kind === 'customer' ? ownerId : null,
    csrf,
    now,
    now,
    now + maxMs,
  );
  return { token, csrf };
}

export async function login(ctx: Ctx, username: string, pin: string): Promise<SessionInfo> {
  const now = ctx.clock.now();
  const user = ctx.db.one<UserRow>(
    'SELECT * FROM users WHERE username = ? AND active = 1',
    username.trim().toLowerCase(),
  );
  if (user && user.locked_until > now) {
    const wait = Math.ceil((user.locked_until - now) / 1000);
    throw new AppError(
      'locked',
      `Too many wrong PINs. Try again in ${wait > 90 ? `${Math.ceil(wait / 60)} minutes` : `${wait} seconds`}.`,
      { retryAfterSec: wait },
    );
  }
  // Hash even for an unknown user, so the time taken does not say whether the username exists.
  const salt = user?.pin_salt ?? '00'.repeat(16);
  const candidate = await hashPin(pin, salt, ctx.cfg.scryptN);
  const ok = user !== undefined && safeEqualHex(candidate, user.pin_hash);
  if (!user || !ok) {
    if (user) {
      const failed = user.failed_attempts + 1;
      if (failed >= MAX_FAILURES) {
        ctx.db.run(
          'UPDATE users SET failed_attempts = 0, lock_level = lock_level + 1, locked_until = ? WHERE id = ?',
          now + lockSeconds(ctx, user.lock_level) * 1000,
          user.id,
        );
        audit(ctx, { kind: 'system', name: 'system' }, 'login.locked', 'user', user.id, {
          level: user.lock_level + 1,
        });
      } else {
        ctx.db.run('UPDATE users SET failed_attempts = ? WHERE id = ?', failed, user.id);
      }
    }
    throw new AppError('unauthenticated', BAD_LOGIN);
  }
  ctx.db.run('UPDATE users SET failed_attempts = 0, lock_level = 0, locked_until = 0 WHERE id = ?', user.id);
  const { token, csrf } = openSession(ctx, 'staff', user.id, ctx.cfg.sessionMaxMs);
  const actor: Actor = { kind: 'staff', id: user.id, name: user.display_name, role: user.role };
  audit(ctx, actor, 'login', 'user', user.id);
  return { token, csrf, actor };
}

interface SessionRow {
  kind: 'staff' | 'customer';
  user_id: number | null;
  connection_id: number | null;
  csrf: string;
  last_seen_at: number;
  expires_at: number;
}

/** Looks a token up, enforces idle and absolute expiry, and slides the idle window. Null when it is not valid. */
export function resolveSession(
  ctx: Ctx,
  token: string | undefined,
  kind: 'staff' | 'customer',
): { actor: Actor; csrf: string } | null {
  if (!token) return null;
  const hash = sha256Hex(token);
  const row = ctx.db.one<SessionRow>(
    'SELECT kind, user_id, connection_id, csrf, last_seen_at, expires_at FROM sessions WHERE token_hash = ?',
    hash,
  );
  if (!row || row.kind !== kind) return null;
  const now = ctx.clock.now();
  const idle = kind === 'staff' ? ctx.cfg.sessionIdleMs : ctx.cfg.customerIdleMs;
  if (now >= row.expires_at || now - row.last_seen_at >= idle) {
    ctx.db.run('DELETE FROM sessions WHERE token_hash = ?', hash);
    return null;
  }
  ctx.db.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now, hash);
  if (kind === 'staff') {
    const u = ctx.db.one<UserRow>('SELECT * FROM users WHERE id = ? AND active = 1', row.user_id as number);
    if (!u) return null;
    return { csrf: row.csrf, actor: { kind: 'staff', id: u.id, name: u.display_name, role: u.role } };
  }
  const c = ctx.db.one<{ id: number; name: string; erased: number }>(
    `SELECT c.id, cu.name, cu.erased FROM connections c JOIN customers cu ON cu.id = c.customer_id
     WHERE c.id = ? AND c.status = 'active'`,
    row.connection_id as number,
  );
  if (!c || c.erased) return null;
  return { csrf: row.csrf, actor: { kind: 'customer', id: c.id, name: c.name } };
}

export function logout(ctx: Ctx, token: string | undefined): void {
  if (token) ctx.db.run('DELETE FROM sessions WHERE token_hash = ?', sha256Hex(token));
}

// ---- customers -----------------------------------------------------------------------------------------------

const PER_ACCOUNT = { limit: 5, windowMs: 15 * 60_000 };
const PER_CLIENT = { limit: 20, windowMs: 15 * 60_000 };

function recentFailures(ctx: Ctx, key: string, windowMs: number): number {
  return (
    ctx.db.one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM rate_events WHERE key = ? AND at > ?',
      key,
      ctx.clock.now() - windowMs,
    )?.n ?? 0
  );
}

export function phoneHash(ctx: Ctx, normalisedPhone: string): string {
  const pepper =
    ctx.db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'phone_pepper'`)?.value ?? '';
  return hmacHex(pepper, normalisedPhone);
}

/**
 * A customer opens their account with the account number and the registered phone number. Both are checked together
 * and a failure says the same thing whatever was wrong. Failures are counted per account number and per client, so
 * neither guessing one account's phone nor walking through account numbers gets far (docs/DECISIONS.md ADR-08).
 */
export function customerLogin(
  ctx: Ctx,
  input: { account: string; phone: string; client?: string },
): SessionInfo {
  const account = normaliseAccount(input.account);
  const phone = normalisePhone(input.phone);
  const client = input.client ?? 'local';
  const keys = [`c:acct:${account || '-'}`, `c:client:${client}`];
  const limited =
    recentFailures(ctx, keys[0] as string, PER_ACCOUNT.windowMs) >= PER_ACCOUNT.limit ||
    recentFailures(ctx, keys[1] as string, PER_CLIENT.windowMs) >= PER_CLIENT.limit;
  if (limited) {
    throw new AppError(
      'rate_limited',
      'Too many tries. Wait 15 minutes, or ask the water office for your balance.',
      {
        retryAfterSec: 900,
      },
    );
  }
  const fail = (): never => {
    for (const k of keys) ctx.db.run('INSERT INTO rate_events (key, at) VALUES (?, ?)', k, ctx.clock.now());
    throw new AppError(
      'unauthenticated',
      'We could not match that account number and phone number. Check both and try again.',
    );
  };
  if (!account || !phone) return fail();
  const connection = connectionByAccount(ctx, input.account);
  if (!connection) return fail();
  const customer = ctx.db.one<{ name: string; phone_hash: string; erased: number }>(
    'SELECT name, phone_hash, erased FROM customers WHERE id = ?',
    connection.customer_id,
  );
  // Compare even when the account is unknown or erased, so the time taken says nothing.
  const same = safeEqualHex(phoneHash(ctx, phone), customer?.phone_hash ?? '0'.repeat(64));
  if (!customer || customer.erased || !same) return fail();
  const { token, csrf } = openSession(ctx, 'customer', connection.id, ctx.cfg.customerMaxMs);
  const actor: Actor = { kind: 'customer', id: connection.id, name: customer.name };
  audit(ctx, actor, 'customer.login', 'connection', connection.id);
  return { token, csrf, actor };
}
