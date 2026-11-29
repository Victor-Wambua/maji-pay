/**
 * Time rules: store UTC epoch milliseconds, show Africa/Nairobi, cut days at Nairobi midnight.
 * Kenya has no daylight saving, so Nairobi is a fixed UTC+3 and day maths is plain integer arithmetic.
 * Nothing in the domain calls Date.now(): every caller is given a Clock.
 */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/** A clock whose time can be moved to a given instant. The demo seed uses it to build a believable history. */
export interface TimeControl extends Clock {
  travelTo(ms: number): void;
}

/** The real clock plus an offset: it keeps running, and `travelTo` moves where it starts. `travelTo(Date.now())` resets it. */
export class TravelClock implements TimeControl {
  private shift = 0;
  now(): number {
    return Date.now() + this.shift;
  }
  travelTo(ms: number): void {
    this.shift = ms - Date.now();
  }
}

/** A clock a test (or the demo's "skip ahead") can move. */
export class ManualClock implements TimeControl {
  private t: number;
  constructor(startMs: number) {
    this.t = startMs;
  }
  now(): number {
    return this.t;
  }
  set(ms: number): void {
    this.t = ms;
  }
  travelTo(ms: number): void {
    this.t = ms;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

export const NAIROBI_OFFSET_MS = 3 * 3_600_000;
const DAY = 86_400_000;

/** `2026-11-28`, the Nairobi calendar day of an instant. */
export function nairobiDate(ms: number): string {
  return new Date(ms + NAIROBI_OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant of 00:00 Nairobi on the given `YYYY-MM-DD`. */
export function startOfNairobiDate(date: string): number {
  const t = Date.parse(`${date}T00:00:00.000Z`);
  if (Number.isNaN(t)) throw new RangeError(`Not a date: ${date}`);
  return t - NAIROBI_OFFSET_MS;
}

export function startOfNairobiDay(ms: number): number {
  return startOfNairobiDate(nairobiDate(ms));
}

/** Monday 00:00 Nairobi of the week that contains `ms`. */
export function startOfNairobiWeek(ms: number): number {
  const day = new Date(ms + NAIROBI_OFFSET_MS).getUTCDay(); // 0 = Sunday
  const sinceMonday = (day + 6) % 7;
  return startOfNairobiDay(ms) - sinceMonday * DAY;
}

export function addDays(date: string, days: number): string {
  return nairobiDate(startOfNairobiDate(date) + days * DAY);
}

const dateTimeFmt = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'Africa/Nairobi',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dateFmt = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'Africa/Nairobi',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** "28 Nov 2026, 14:05" in Nairobi time. */
export function formatDateTime(ms: number): string {
  return dateTimeFmt.format(ms);
}

/** "28 Nov 2026" in Nairobi time. */
export function formatDate(ms: number): string {
  return dateFmt.format(ms);
}

/** Formats a stored `YYYY-MM-DD` without letting a time zone shift it. */
export function formatDateString(date: string): string {
  return dateFmt.format(startOfNairobiDate(date));
}

/**
 * Reads a statement time such as `2026-03-10 08:15:30`, `10/03/2026 08:15` or `10-03-2026 08:15:30` as
 * Nairobi local time. Returns null when it is not a date and time.
 */
export function parseNairobiDateTime(text: string): number | null {
  const t = text.trim();
  let y: number, mo: number, d: number;
  let rest: string;
  let m = /^(\d{4})-(\d{2})-(\d{2})[T ](.+)$/.exec(t);
  if (m) {
    y = Number(m[1]);
    mo = Number(m[2]);
    d = Number(m[3]);
    rest = m[4] as string;
  } else {
    m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})[T ](.+)$/.exec(t);
    if (!m) return null;
    d = Number(m[1]);
    mo = Number(m[2]);
    y = Number(m[3]);
    rest = m[4] as string;
  }
  const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(rest);
  if (!hm) return null;
  const h = Number(hm[1]);
  const mi = Number(hm[2]);
  const s = hm[3] === undefined ? 0 : Number(hm[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const utc = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(utc);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return utc - NAIROBI_OFFSET_MS;
}

// ---- billing periods ------------------------------------------------------------------------------------------

/** `2026-11`: the Nairobi calendar month of an instant. A billing period is a calendar month. */
export function periodOf(ms: number): string {
  return nairobiDate(ms).slice(0, 7);
}

export const isPeriod = (p: unknown): p is string =>
  typeof p === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);

export function nextPeriod(period: string): string {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

export function prevPeriod(period: string): string {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** The last day of a period as `YYYY-MM-DD`. */
export function lastDayOfPeriod(period: string): string {
  return addDays(`${nextPeriod(period)}-01`, -1);
}

/** Whole days from one `YYYY-MM-DD` to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((startOfNairobiDate(to) - startOfNairobiDate(from)) / DAY);
}

const periodFmt = new Intl.DateTimeFormat('en-KE', { timeZone: 'UTC', month: 'long', year: 'numeric' });

/** "November 2026". */
export function formatPeriod(period: string): string {
  return periodFmt.format(Date.parse(`${period}-01T00:00:00Z`));
}
