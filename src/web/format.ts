import { formatDate, formatDateString, formatDateTime } from '../shared/time.ts';
import { formatKes, formatNumber } from '../shared/money.ts';

/** Amounts, numbers and dates all go through Intl (en-KE, Africa/Nairobi) in the shared modules. */
export const kes = formatKes;
export const num = formatNumber;
export const dateTime = formatDateTime;
export const date = formatDate;
export const dateOnly = formatDateString;

export const receiptNo = (n: number): string => `R-${String(n).padStart(6, '0')}`;
export const testReceiptNo = (n: number): string => `T-${String(n).padStart(6, '0')}`;

/** Share of a total as a whole percentage, for a bar. */
export const pct = (part: number, whole: number): number =>
  whole <= 0 ? 0 : Math.max(0, Math.min(100, Math.round((part / whole) * 100)));
