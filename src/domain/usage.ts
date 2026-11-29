import { roundHalfUp } from '../shared/money.ts';

/**
 * Reading rules, pure. A reading is the cumulative number on the meter's digits, in whole cubic metres. Use is the
 * difference to the previous reading of the same meter. See docs/DECISIONS.md ADR-04 and ADR-05.
 */
export const RULES = {
  /** A use above this many times the customer's recent monthly average is flagged. */
  highUseFactor: 3,
  /** ...but only when the use is at least this many cubic metres, so 2 m³ to 7 m³ is not a leak alert. */
  highUseFloor: 10,
  /** Zero use is unusual for a customer who normally uses at least this many cubic metres a month. */
  zeroUseNormalAvg: 5,
  /** The average looks at the latest this many real uses. */
  averageOver: 3,
  /** A meter's digits cannot exceed this. */
  maxReading: 9_999_999,
  /** More than this many cubic metres between two readings is refused as a typing mistake. */
  maxUse: 10_000,
} as const;

export type ReadingFlag = 'high_use' | 'zero_use' | 'consecutive_estimates';

export const FLAG_TEXT: Record<ReadingFlag, string> = {
  high_use: 'Use is much higher than usual. Possible leak, or a digit typed wrongly.',
  zero_use: 'No water used, but this customer normally uses some. Possible stuck or bypassed meter.',
  consecutive_estimates: 'The previous reading was also an estimate. Please try to read this meter.',
};

export type Assessment =
  | { ok: true; use: number; flags: ReadingFlag[] }
  | {
      ok: false;
      reason: 'not_whole' | 'out_of_range' | 'lower_than_previous' | 'too_much';
      previous: number | null;
    };

export interface AssessInput {
  value: unknown;
  /** The meter's previous real reading, or null for the first reading of a meter (an opening reading sets it). */
  previous: number | null;
  /** The customer's recent real uses in cubic metres per month, newest first. Estimates are not included. */
  recentUses: readonly number[];
  /** How many billing periods the use covers: 1, or more when earlier months were estimated. */
  periodsCovered: number;
  /** The reading before this one was an estimate. */
  previousWasEstimate: boolean;
}

/** The average of up to `averageOver` recent uses, rounded half up. Null when there is no history to average. */
export function averageUse(recentUses: readonly number[]): number | null {
  const take = recentUses.slice(0, RULES.averageOver);
  if (take.length === 0) return null;
  return roundHalfUp(
    take.reduce((n, u) => n + u, 0),
    take.length,
  );
}

/** What to bill for a month that could not be read: the recent average. Null when there is nothing to base it on. */
export const estimateUse = averageUse;

export function assessReading(input: AssessInput): Assessment {
  const { value, previous } = input;
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    return { ok: false, reason: 'not_whole', previous };
  if (value < 0 || value > RULES.maxReading) return { ok: false, reason: 'out_of_range', previous };
  const base = previous ?? value;
  if (value < base) return { ok: false, reason: 'lower_than_previous', previous };
  const use = value - base;
  if (use > RULES.maxUse) return { ok: false, reason: 'too_much', previous };
  const flags: ReadingFlag[] = [];
  const avg = averageUse(input.recentUses);
  const span = Math.max(1, input.periodsCovered);
  if (avg !== null) {
    if (use >= RULES.highUseFloor && use > RULES.highUseFactor * avg * span) flags.push('high_use');
    if (use === 0 && avg >= RULES.zeroUseNormalAvg) flags.push('zero_use');
  }
  if (input.previousWasEstimate) flags.push('consecutive_estimates');
  return { ok: true, use, flags };
}

// ---- estimates and true-up ---------------------------------------------------------------------------------------

export interface TrueUpState {
  /** Cubic metres billed on estimates since the last real reading. */
  estimatedSinceReal: number;
  /** Cubic metres the customer was over-billed, to be set against future use. */
  credit: number;
}

export const START: TrueUpState = { estimatedSinceReal: 0, credit: 0 };

export type PeriodRecord =
  | { kind: 'estimate'; use: number }
  /** `use` is the meter's movement since the last real reading, which can span several estimated months. */
  | { kind: 'real'; use: number };

/**
 * Cubic metres to bill for one period, and the state to carry on with.
 *
 * An estimate bills the estimated volume. A real reading bills the volume the meter moved since the last real
 * reading, minus what was already billed on estimates, minus any credit; when that is negative the customer was
 * over-billed and the excess becomes a credit against future use, so no cubic metre is billed twice or lost.
 */
export function settleUse(state: TrueUpState, rec: PeriodRecord): { bill: number; state: TrueUpState } {
  if (rec.kind === 'estimate') {
    return {
      bill: rec.use,
      state: { estimatedSinceReal: state.estimatedSinceReal + rec.use, credit: state.credit },
    };
  }
  const owed = rec.use - state.estimatedSinceReal - state.credit;
  return { bill: Math.max(0, owed), state: { estimatedSinceReal: 0, credit: Math.max(0, -owed) } };
}
