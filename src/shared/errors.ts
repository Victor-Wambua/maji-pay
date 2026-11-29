/** Errors the server raises on purpose. Every one carries a message that is safe to show a person. */
export type ErrorCode =
  | 'validation'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'locked'
  | 'period_closed'
  | 'gateway_unreachable'
  | 'gateway_rejected'
  | 'too_large'
  | 'invariant';

const STATUS: Record<ErrorCode, number> = {
  validation: 422,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  locked: 423,
  period_closed: 409,
  gateway_unreachable: 502,
  gateway_rejected: 422,
  too_large: 413,
  invariant: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly field: string | undefined;
  readonly retryAfterSec: number | undefined;
  constructor(code: ErrorCode, message: string, opts: { field?: string; retryAfterSec?: number } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.field = opts.field;
    this.retryAfterSec = opts.retryAfterSec;
  }
  get status(): number {
    return STATUS[this.code];
  }
}

export const fail = (code: ErrorCode, message: string, field?: string): never => {
  throw new AppError(code, message, field === undefined ? {} : { field });
};
