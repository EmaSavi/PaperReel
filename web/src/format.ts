import type { Paper } from './types';

const PARTICLES = new Set(['van', 'von', 'de', 'der', 'den', 'del', 'della', 'di', 'da', 'du', 'la', 'le', 'ter', 'ten', 'bin', 'ibn', 'al', 'el', 'dos', 'das', 'do']);
const SUFFIX_RE = /^(jr\.?|sr\.?|ii|iii|iv)$/i;

const firstChar = (s: string): string => (Array.from(s)[0] ?? '').toLocaleUpperCase('en');

function initialize(token: string): string {
  if (token.includes('-')) {
    return token
      .split('-')
      .filter(Boolean)
      .map((t) => `${firstChar(t)}.`)
      .join('-');
  }
  // "JQ" style run of capitals -> "J. Q."
  if (/^\p{Lu}{2,3}$/u.test(token)) return Array.from(token).map((c) => `${c}.`).join(' ');
  return `${firstChar(token)}.`;
}

/** "Jane Q. Smith" -> "J. Q. Smith"; keeps particles and suffixes with the surname. */
export function abbreviateAuthor(name: string): string {
  let clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  const comma = clean.indexOf(',');
  if (comma > 0) {
    const rest = clean.slice(comma + 1).trim();
    if (rest) clean = `${rest} ${clean.slice(0, comma).trim()}`;
  }
  const tokens = clean.split(' ');
  if (tokens.length === 1) return clean;
  let suffix = '';
  if (tokens.length > 2 && SUFFIX_RE.test(tokens[tokens.length - 1])) suffix = ` ${tokens.pop()}`;
  let s = tokens.length - 1;
  while (s > 1 && PARTICLES.has(tokens[s - 1].toLowerCase())) s--;
  const given = tokens.slice(0, s).map(initialize).join(' ');
  return `${given} ${tokens.slice(s).join(' ')}${suffix}`;
}

/** First 3 + "…" + last when more than 4 authors. */
export function formatAuthors(authors: readonly string[]): string {
  const abbr = authors.map(abbreviateAuthor).filter(Boolean);
  if (abbr.length <= 4) return abbr.join(', ');
  return [...abbr.slice(0, 3), '…', abbr[abbr.length - 1]].join(', ');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function shortDate(date: string, now: Date): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  const base = `${MONTHS[m - 1]} ${d}`;
  return y === now.getUTCFullYear() ? base : `${base}, ${y}`;
}

/** Relative to the UTC calendar day (data dates are UTC). */
export function relativeDate(date: string, now: Date): string {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(t)) return date;
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  const diff = Math.round((today - t) / 86_400_000);
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff < 7) return `${diff} days ago`;
  return shortDate(date, now);
}

/** Up to `max` chips: keywords first, then topics, case-insensitively de-duplicated. */
export function cardChips(p: Pick<Paper, 'keywords' | 'topics'>, max = 4): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of [...p.keywords, ...p.topics]) {
    const k = t.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(t.trim());
    if (out.length >= max) break;
  }
  return out;
}
