/**
 * Suggestions for a mistyped admission number. These are only ever shown to a person, who must choose one:
 * nothing here is applied on its own, however close the match.
 */
export type SuggestionReason =
  | 'one_digit_different'
  | 'two_characters_swapped'
  | 'missing_character'
  | 'extra_character'
  | 'letter_for_digit'
  | 'prefix_or_separator'
  | 'two_edits';

export interface Candidate {
  id: number;
  admission: string;
}

export interface Suggestion extends Candidate {
  distance: number;
  reason: SuggestionReason;
  /** More than one candidate is equally close: the person must look carefully. */
  ambiguous: boolean;
}

/** Upper case, and only letters and digits: "adm/1034", "ADM 1034" and "Adm-1034" are the same text. */
export function normaliseAccount(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const LOOKALIKE: Record<string, string> = { O: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6' };

/** Optimal-string-alignment distance: insertion, deletion, substitution and swapping two neighbours each cost 1. */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) (d[i] as number[])[0] = i;
  for (let j = 0; j <= n; j++) (d[0] as number[])[j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const row = d[i] as number[];
      row[j] = Math.min(
        (d[i - 1] as number[])[j]! + 1,
        row[j - 1]! + 1,
        (d[i - 1] as number[])[j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j]!, (d[i - 2] as number[])[j - 2]! + 1);
      }
    }
  }
  return (d[m] as number[])[n] as number;
}

function reasonFor(typed: string, real: string, distance: number): SuggestionReason {
  const strip = (x: string) => x.replace(/^[A-Z]+/, '');
  if (typed !== real && strip(typed) === strip(real)) return 'prefix_or_separator';
  if (distance === 1 && typed.length === real.length) {
    const differing = [...typed].flatMap((c, i) => (c === real[i] ? [] : [i]));
    if (differing.length === 2) return 'two_characters_swapped';
    const at = differing[0] as number;
    return LOOKALIKE[typed[at] as string] === real[at] ? 'letter_for_digit' : 'one_digit_different';
  }
  if (distance === 1) return typed.length < real.length ? 'missing_character' : 'extra_character';
  return 'two_edits';
}

/**
 * Up to `max` candidates within two edits (one edit when the number is three characters or shorter), closest
 * first, then by admission number so the order is stable. Short numbers are too easy to confuse for a two-edit
 * match to mean anything.
 */
export function suggest(raw: string, candidates: readonly Candidate[], max = 3): Suggestion[] {
  const typed = normaliseAccount(raw);
  if (typed.length < 2) return [];
  const limit = typed.length <= 3 ? 1 : 2;
  const scored: Omit<Suggestion, 'ambiguous'>[] = [];
  for (const c of candidates) {
    const real = normaliseAccount(c.admission);
    if (real === typed) continue; // an exact match is not a suggestion, it is a match
    const lookalikeTyped = [...typed].map((ch) => LOOKALIKE[ch] ?? ch).join('');
    const distance = Math.min(editDistance(typed, real), lookalikeTyped === real ? 1 : Infinity);
    const stripped = typed.replace(/^[A-Z]+/, '');
    const strippedMatch = stripped.length >= 3 && stripped === real.replace(/^[A-Z]+/, '');
    const d = strippedMatch ? Math.min(distance, 1) : distance;
    if (d > limit) continue;
    scored.push({ id: c.id, admission: c.admission, distance: d, reason: reasonFor(typed, real, d) });
  }
  scored.sort((a, b) => a.distance - b.distance || a.admission.localeCompare(b.admission));
  const top = scored.slice(0, max);
  return top.map((s) => ({ ...s, ambiguous: scored.filter((o) => o.distance === s.distance).length > 1 }));
}
