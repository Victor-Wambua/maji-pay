import { daysBetween } from '../shared/time.ts';

/**
 * Arrears ageing, pure and derived. Money in is applied to the oldest charge first; whatever is left of each charge is
 * placed in a bucket by how many days past its due date it is. Nothing here is stored (docs/DECISIONS.md ADR-06).
 */
export interface Charged {
  id: string;
  /** `YYYY-MM-DD` Nairobi. */
  dueOn: string;
  /** Whole shillings, above zero. */
  amount: number;
}

export interface Aged extends Charged {
  remaining: number;
  /** Days after the due date; zero or negative means not yet due. */
  daysOverdue: number;
}

export interface Ageing {
  items: Aged[];
  buckets: { notDue: number; d1to30: number; d31to60: number; d61to90: number; over90: number };
  /** Total still owed. */
  owed: number;
  /** Money in that no charge needed: the customer is in credit by this much. */
  credit: number;
}

export function bucketOf(daysOverdue: number): keyof Ageing['buckets'] {
  if (daysOverdue <= 0) return 'notDue';
  if (daysOverdue <= 30) return 'd1to30';
  if (daysOverdue <= 60) return 'd31to60';
  if (daysOverdue <= 90) return 'd61to90';
  return 'over90';
}

/** `credits` is everything paid or credited to the account in total. */
export function ageBalance(charges: readonly Charged[], credits: number, today: string): Ageing {
  const ordered = [...charges].sort((a, b) =>
    a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : a.id < b.id ? -1 : 1,
  );
  let left = Math.max(0, credits);
  const buckets = { notDue: 0, d1to30: 0, d31to60: 0, d61to90: 0, over90: 0 };
  const items: Aged[] = ordered.map((c) => {
    const take = Math.min(left, c.amount);
    left -= take;
    const remaining = c.amount - take;
    const daysOverdue = daysBetween(c.dueOn, today);
    buckets[bucketOf(daysOverdue)] += remaining;
    return { ...c, remaining, daysOverdue };
  });
  return { items, buckets, owed: items.reduce((n, i) => n + i.remaining, 0), credit: left };
}

export interface DisconnectRule {
  /** A charge counts as long overdue once it is this many days past its due date. */
  graceDays: number;
  /** The long-overdue amount at which a customer is listed. */
  threshold: number;
}

/** The amount that is both unpaid and past the grace days, and whether it puts the customer on the list. */
export function overduePastGrace(ageing: Ageing, rule: DisconnectRule): { amount: number; listed: boolean } {
  const amount = ageing.items
    .filter((i) => i.daysOverdue > rule.graceDays)
    .reduce((n, i) => n + i.remaining, 0);
  return { amount, listed: amount > 0 && amount >= rule.threshold };
}
