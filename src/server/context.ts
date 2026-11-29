import { AppError } from '../shared/errors.ts';
import type { Clock } from '../shared/time.ts';
import type { Db } from './db/types.ts';
import type { GatewayClient, GatewayMode } from './gateway/types.ts';

export type Role = 'reader' | 'treasurer' | 'manager' | 'viewer';

export type Actor =
  | { kind: 'staff'; id: number; name: string; role: Role }
  /** A customer signed in with an account number and phone. `id` is the connection (the account). */
  | { kind: 'customer'; id: number; name: string }
  | { kind: 'system'; name: string };

export interface Config {
  /** scrypt cost; lowered in tests only. */
  scryptN: number;
  /** First step of the staff lockout ladder, in seconds: 60, 120, 240 ... capped at one hour. */
  lockBaseSec: number;
  sessionIdleMs: number;
  sessionMaxMs: number;
  customerIdleMs: number;
  customerMaxMs: number;
  /** Smallest gap between two asks of the gateway for the same payment. */
  pollMinGapMs: number;
  /** After this long a prompt that was never answered is given up on locally. */
  requestWindowMs: number;
  /** A given-up prompt is still checked this long, in case the gateway reports a late success. */
  lateWatchMs: number;
  /** Sandbox charge. KES 1, flat. */
  sandboxCharge: number;
  /** Largest body the API reads, in bytes. */
  maxBodyBytes: number;
}

export const DEFAULT_CONFIG: Config = {
  scryptN: 16_384,
  lockBaseSec: 60,
  sessionIdleMs: 30 * 60_000,
  sessionMaxMs: 12 * 3_600_000,
  customerIdleMs: 15 * 60_000,
  customerMaxMs: 60 * 60_000,
  pollMinGapMs: 1_200,
  requestWindowMs: 15 * 60_000,
  lateWatchMs: 24 * 3_600_000,
  sandboxCharge: 1,
  maxBodyBytes: 1_100_000,
};

export type GatewayRegistry = Record<GatewayMode, GatewayClient>;

export interface Ctx {
  db: Db;
  clock: Clock;
  cfg: Config;
  gateways: GatewayRegistry;
}

export type StaffActor = Extract<Actor, { kind: 'staff' }>;
export type CustomerActor = Extract<Actor, { kind: 'customer' }>;

/** Every service function that acts for staff starts here: who may do this, checked on the server. */
export function requireStaff(actor: Actor, roles: readonly Role[]): StaffActor {
  if (actor.kind !== 'staff') throw new AppError('unauthenticated', 'Sign in to continue.');
  if (!roles.includes(actor.role)) {
    throw new AppError('forbidden', 'Your role cannot do this. Ask a colleague who can.');
  }
  return actor;
}

export function requireCustomer(actor: Actor): CustomerActor {
  if (actor.kind !== 'customer') throw new AppError('unauthenticated', 'Open your account first.');
  return actor;
}

export const SYSTEM: Actor = { kind: 'system', name: 'system' };

/** Who may read what, in one place so the tests can walk it. */
export const ALL_STAFF: readonly Role[] = ['reader', 'treasurer', 'manager', 'viewer'];
export const OFFICE: readonly Role[] = ['treasurer', 'manager'];
export const OFFICE_AND_VIEWER: readonly Role[] = ['treasurer', 'manager', 'viewer'];
export const FIELD: readonly Role[] = ['reader', 'treasurer', 'manager'];

export const actorLabel = (a: Actor): string => (a.kind === 'system' ? 'system' : `${a.kind}:${a.name}`);
export const actorId = (a: Actor): number | null => (a.kind === 'system' ? null : a.id);
