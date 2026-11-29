/**
 * The tariff, as a pure function. A bill is a standing charge plus water used, charged in bands: the first cubic
 * metres at one rate, the next at a dearer rate, and so on. Everything here is a whole number: cubic metres are whole
 * (the black digits on the meter), rates are whole shillings per cubic metre, so a band's charge is exact and no
 * rounding happens anywhere in a bill (docs/DECISIONS.md ADR-02, ADR-03).
 *
 * The sample tariff in the demo is invented. It is not a regulator-approved tariff.
 */
export interface Band {
  /** Cumulative upper bound in cubic metres, inclusive. `null` on the last band: it has no upper bound. */
  upTo: number | null;
  /** Whole shillings per cubic metre. */
  rate: number;
}

export interface Tariff {
  /** Whole shillings, charged every month a connection is billed, whatever the use. */
  standing: number;
  bands: readonly Band[];
}

export interface BandLine {
  /** 1-based position of the band. */
  seq: number;
  /** First cubic metre the band covers (1, 7, 21 ...). */
  fromM3: number;
  /** Last cubic metre the band covers; null for the open band. */
  toM3: number | null;
  /** Cubic metres of this bill that fall in the band. Never zero: untouched bands have no line. */
  m3: number;
  rate: number;
  amount: number;
}

export interface Charge {
  use: number;
  standing: number;
  lines: BandLine[];
  total: number;
}

/** Limits that keep every bill far inside the safe integer range and inside the database's amount check. */
export const LIMITS = {
  maxUse: 10_000,
  maxRate: 900,
  maxStanding: 50_000,
  maxBands: 6,
  /** The database refuses a bill above this. */
  maxBill: 10_000_000,
} as const;

const isWhole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);

/** Plain-language problems with a tariff; an empty list means it can be stored. */
export function validateTariff(t: Tariff): string[] {
  const problems: string[] = [];
  if (!isWhole(t.standing) || t.standing < 0 || t.standing > LIMITS.maxStanding) {
    problems.push(`The standing charge must be a whole number of shillings from 0 to ${LIMITS.maxStanding}.`);
  }
  if (t.bands.length < 1 || t.bands.length > LIMITS.maxBands) {
    problems.push(`A tariff needs 1 to ${LIMITS.maxBands} bands.`);
    return problems;
  }
  let previous = 0;
  t.bands.forEach((b, i) => {
    const n = i + 1;
    const last = i === t.bands.length - 1;
    if (!isWhole(b.rate) || b.rate < 0 || b.rate > LIMITS.maxRate) {
      problems.push(`Band ${n}: the rate must be a whole number of shillings from 0 to ${LIMITS.maxRate}.`);
    }
    if (last) {
      if (b.upTo !== null) problems.push(`Band ${n} is the last band, so it must have no upper limit.`);
    } else if (b.upTo === null) {
      problems.push(`Band ${n} has no upper limit but is not the last band.`);
    } else if (!isWhole(b.upTo) || b.upTo <= previous) {
      problems.push(
        `Band ${n}: the upper limit must be a whole number of cubic metres above ${previous} (the band before it).`,
      );
    } else if (b.upTo > LIMITS.maxUse) {
      problems.push(`Band ${n}: the upper limit cannot be above ${LIMITS.maxUse} cubic metres.`);
    } else {
      previous = b.upTo;
    }
  });
  return problems;
}

export function isValidUse(use: unknown): use is number {
  return isWhole(use) && use >= 0 && use <= LIMITS.maxUse;
}

/**
 * The charge for `use` cubic metres. Throws a RangeError for a use that is not a whole number from 0 to the limit
 * or for a tariff that does not validate: callers validate input first and turn the problem into a message.
 */
export function computeCharge(tariff: Tariff, use: number): Charge {
  if (!isValidUse(use)) throw new RangeError('use must be a whole number of cubic metres from 0 to 10,000');
  const problems = validateTariff(tariff);
  if (problems.length > 0) throw new RangeError(problems[0]);
  const lines: BandLine[] = [];
  let floor = 0;
  tariff.bands.forEach((b, i) => {
    const ceiling = b.upTo ?? Infinity;
    const m3 = Math.max(0, Math.min(use, ceiling) - floor);
    if (m3 > 0) {
      lines.push({ seq: i + 1, fromM3: floor + 1, toM3: b.upTo, m3, rate: b.rate, amount: m3 * b.rate });
    }
    floor = b.upTo ?? floor;
  });
  const total = tariff.standing + lines.reduce((n, l) => n + l.amount, 0);
  return { use, standing: tariff.standing, lines, total };
}

/** "First 6 m³", "7 to 20 m³", "Above 20 m³": the words a customer reads on a bill. */
export function bandLabel(line: Pick<BandLine, 'seq' | 'fromM3' | 'toM3'>): string {
  if (line.toM3 === null) return `Above ${line.fromM3 - 1} m³`;
  if (line.seq === 1) return `First ${line.toM3} m³`;
  return `${line.fromM3} to ${line.toM3} m³`;
}
