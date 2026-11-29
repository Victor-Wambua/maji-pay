import { AppError } from './errors.ts';

/** Money is a whole number of Kenyan shillings. Never a float, never cents. */
export type Kes = number;

export const CURRENCY = 'KES';
/** No single payment, invoice line or balance can exceed this. It keeps every sum far inside Number.MAX_SAFE_INTEGER. */
export const MAX_KES = 10_000_000;

export function isKes(n: unknown): n is Kes {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= MAX_KES;
}

export function assertKes(n: unknown, field: string, label = 'Amount'): Kes {
  if (!isKes(n)) {
    throw new AppError('validation', `${label} must be a whole number of shillings, for example 3,500.`, {
      field,
    });
  }
  return n;
}

/**
 * Reads what a person typed into an amount box: digits and thousands commas only.
 * "3,500" is 3500. "3500.50", "-5", "1e3" and "" are refused so no cents are ever guessed.
 */
export function parseAmountInput(text: string): Kes | null {
  const t = text.trim();
  if (!/^\d{1,3}(,\d{3})*$|^\d+$/.test(t)) return null;
  const n = Number(t.replace(/,/g, ''));
  return isKes(n) ? n : null;
}

/**
 * Reads an amount in a statement cell, which may carry "," and ".00". A fraction that is not zero returns
 * 'fraction': the row is real money the app cannot represent, so a person must look at it.
 */
export function parseStatementAmount(text: string): Kes | 'fraction' | null {
  const m = /^(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  if (m[2] !== undefined && Number(m[2]) !== 0) return 'fraction';
  const n = Number((m[1] as string).replace(/,/g, ''));
  return isKes(n) ? n : null;
}

/**
 * Integer division that rounds halves up, for non-negative integers. The ONLY rounding in the product: it is used for
 * the estimate of a missing reading and for percentages. A bill never rounds (whole cubic metres times whole-shilling
 * rates are exact), see docs/DECISIONS.md ADR-02.
 */
export function roundHalfUp(n: number, d: number): number {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 0 || d <= 0) {
    throw new RangeError('roundHalfUp needs a non-negative integer over a positive integer');
  }
  return Math.floor((2 * n + d) / (2 * d));
}

/** A percentage in tenths, as an integer: 243 means 24.3 %. Zero when the whole is zero. */
export function tenthsOfPercent(part: number, whole: number): number {
  return whole <= 0 ? 0 : roundHalfUp(1000 * Math.max(0, part), whole);
}

/** "24.3 %" from tenths of a percent. */
export function formatTenths(t: number): string {
  return `${(t / 10).toFixed(1)} %`;
}

const grouping = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 });

/** "KES 1,250". Tabular figures are a CSS concern. */
export function formatKes(n: Kes): string {
  return `KES ${grouping.format(n)}`;
}

/** The number alone, for table cells under a "KES" heading. */
export function formatNumber(n: number): string {
  return grouping.format(n);
}

/** Any Kenyan format in, `2547XXXXXXXX` out; null when it is not a Kenyan mobile number. */
export function normalisePhone(input: string): string | null {
  const d = input.replace(/[\s\-().]/g, '');
  const m = /^(?:\+?254|0)([17]\d{8})$/.exec(d);
  return m ? `254${m[1]}` : null;
}

/** `2547****111`: enough to recognise your own number, not enough to dial it. */
export function maskPhone(normalised: string): string {
  return `${normalised.slice(0, 4)}****${normalised.slice(-3)}`;
}
