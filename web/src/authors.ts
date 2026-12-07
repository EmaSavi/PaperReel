/** Author-name parsing shared by author filters and exports. Pure. */

const PARTICLES = new Set(['van', 'von', 'de', 'der', 'den', 'del', 'della', 'di', 'da', 'du', 'la', 'le', 'ter', 'ten', 'bin', 'ibn', 'al', 'el', 'dos', 'das', 'do']);
const SUFFIX_RE = /^(jr\.?|sr\.?|ii|iii|iv)$/i;

const EXTRA_FOLD: Record<string, string> = { ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ı: 'i', þ: 'th' };

/** Remove accents/diacritics ("Müller" -> "Muller", "Łukasz" -> "Lukasz"). */
export function stripDiacritics(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[øØłŁđĐßæÆœŒıþ]/g, (c) => EXTRA_FOLD[c] ?? c);
}

/** Lower-case, accent-free, every run of non-alphanumerics collapsed to one space. */
export function foldWords(s: string): string {
  return stripDiacritics(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export interface ParsedName {
  /** Given-name tokens as written ("Jane", "Q."). */
  given: string[];
  /** Surname including particles ("van Beethoven"). */
  last: string;
  suffix: string;
}

/** Handles "Jane Q. Smith", "Smith, Jane Q.", "J. Q. Smith", "Ludwig van Beethoven", "John Smith Jr.". */
export function parseName(name: string): ParsedName {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) return { given: [], last: '', suffix: '' };
  let suffix = '';
  const comma = clean.indexOf(',');
  if (comma > 0) {
    const last = clean.slice(0, comma).trim();
    const restParts = clean.slice(comma + 1).split(',').map((s) => s.trim()).filter(Boolean);
    if (restParts.length > 1 && SUFFIX_RE.test(restParts[restParts.length - 1])) suffix = restParts.pop()!;
    return { given: (restParts.join(' ').split(' ').filter(Boolean)), last, suffix };
  }
  const tokens = clean.split(' ');
  if (tokens.length > 2 && SUFFIX_RE.test(tokens[tokens.length - 1])) suffix = tokens.pop()!;
  if (tokens.length === 1) return { given: [], last: tokens[0], suffix };
  let s = tokens.length - 1;
  while (s > 1 && PARTICLES.has(tokens[s - 1].toLowerCase())) s--;
  return { given: tokens.slice(0, s), last: tokens.slice(s).join(' '), suffix };
}

/** Initials of the given names: ["Jean-Pierre"] -> [j, p]; ["J.Q."] -> [j, q]; ["JQ"] -> [j, q]. */
function initialsOf(given: readonly string[]): string[] {
  const out: string[] = [];
  for (const tok of given) {
    if (/^\p{Lu}{2,3}$/u.test(tok)) {
      out.push(...Array.from(foldWords(tok).replace(/ /g, ''))); // "JQ" run of capitals
      continue;
    }
    for (const piece of foldWords(tok).split(' ')) if (piece) out.push(Array.from(piece)[0]);
  }
  return out;
}

export interface AuthorKey {
  /** Normalised surname without particles, words separated by one space. */
  last: string;
  initials: string[];
  /** Reading with the last given name as part of a compound surname ("M. Garcia Lopez" = Garcia-Lopez). */
  alt?: { last: string; initials: string[] };
}

const keyCache = new Map<string, AuthorKey>();

export function authorKey(name: string): AuthorKey {
  const hit = keyCache.get(name);
  if (hit) return hit;
  const p = parseName(name);
  const lastWords = foldWords(p.last).split(' ').filter(Boolean);
  while (lastWords.length > 1 && PARTICLES.has(lastWords[0])) lastWords.shift();
  const key: AuthorKey = { last: lastWords.join(' '), initials: initialsOf(p.given) };
  const tail = p.given[p.given.length - 1];
  if (p.given.length >= 2 && key.last && tail.length > 2 && !/[.\-]/.test(tail)) {
    key.alt = { last: `${foldWords(tail)} ${key.last}`, initials: initialsOf(p.given.slice(0, -1)) };
  }
  if (keyCache.size > 20000) keyCache.clear();
  keyCache.set(name, key);
  return key;
}

function compatible(a: { last: string; initials: string[] }, b: { last: string; initials: string[] }): boolean {
  if (!a.last || a.last !== b.last) return false;
  const n = Math.min(a.initials.length, b.initials.length);
  for (let i = 0; i < n; i++) if (a.initials[i] !== b.initials[i]) return false;
  return true;
}

/** Same surname and compatible initials (a missing initial on either side matches anything). */
export function sameAuthor(a: AuthorKey, b: AuthorKey): boolean {
  return compatible(a, b) || (!!a.alt && compatible(a.alt, b)) || (!!b.alt && compatible(a, b.alt));
}
