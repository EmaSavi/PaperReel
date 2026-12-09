import { cardImage } from './browserImage';
import { authorKey, foldWords, sameAuthor } from './authors';
import { CATEGORY_IDS, categorize, categoryShort } from './categories';
import type { DayEntry, Paper } from './types';

export type RangePreset = 'today' | '7d' | '30d' | 'custom';

export type SortMode = 'newest' | 'images' | 'random';

export const SORT_LABELS: Record<SortMode, string> = { newest: 'Newest', images: 'Newest, images first', random: 'Random' };

export interface Filters {
  /** Selected journal ids. Empty = the catalog's default journals (see withDefaultJournals). */
  journals: string[];
  range: RangePreset;
  /** Inclusive YYYY-MM-DD bounds, only used when range === 'custom'. */
  from: string | null;
  to: string | null;
  /** Keyword terms (any may match). Empty = everything. A trailing `*` is a prefix wildcard. */
  include: string[];
  /** Keyword terms; a paper matching any of them is dropped. */
  exclude: string[];
  /** Followed authors / group leaders (any may match). Empty = everything. */
  authors: string[];
  /** Research areas (categories.ts ids, any may match). Empty = everything. */
  categories: string[];
  onlyImages: boolean;
  sort: SortMode;
}

export const DEFAULT_FILTERS: Filters = { journals: [], range: '7d', from: null, to: null, include: [], exclude: [], authors: [], categories: [], onlyImages: false, sort: 'images' };

/**
 * An empty journal selection means "the catalog's default journals" (journals.yaml `default: true`),
 * not every journal: high-volume, image-less sources such as ChemRxiv stay opt-in.
 */
export function withDefaultJournals(f: Filters, journals: readonly { id: string; default?: boolean }[]): Filters {
  if (f.journals.length > 0) return f;
  const defaults = journals.filter((j) => j.default).map((j) => j.id);
  return defaults.length > 0 ? { ...f, journals: defaults } : f;
}

const DAY_MS = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateString(s: unknown): s is string {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s; // rejects 2026-02-30
}

/** Data days are UTC days, so "today" is the current UTC date. */
export function utcDateString(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

export interface DateRange {
  from: string | null;
  to: string | null;
}

const span = (days: number): string => (days % 365 === 0 || days % 365 < 5 ? `${Math.round(days / 365)} year${Math.round(days / 365) === 1 ? '' : 's'}` : `${days} days`);

/** "Papers from the last 90 days (Org. Synth.: 3 years)." for the custom date range. */
export function archiveNote(index: { retention_days?: number; journals?: { abbrev: string; archive_days?: number }[] } | null): string | null {
  const keep = index?.retention_days;
  if (!keep) return null;
  const longer = (index?.journals ?? []).filter((j) => (j.archive_days ?? 0) > keep).map((j) => `${j.abbrev}: ${span(j.archive_days!)}`);
  return `Papers from the last ${keep} days${longer.length ? ` (${longer.join(', ')})` : ''}.`;
}

/** Inclusive date window for the filters; null bound = open. */
export function resolveRange(f: Filters, now: Date): DateRange {
  const today = utcDateString(now);
  switch (f.range) {
    case 'today':
      return { from: today, to: today };
    case '7d':
      return { from: addDays(today, -6), to: today };
    case '30d':
      return { from: addDays(today, -29), to: today };
    case 'custom': {
      let from = isDateString(f.from) ? f.from : null;
      let to = isDateString(f.to) ? f.to : null;
      if (from && to && from > to) [from, to] = [to, from];
      return { from, to };
    }
  }
}

export function dateInRange(date: string, r: DateRange): boolean {
  return (r.from === null || date >= r.from) && (r.to === null || date <= r.to);
}

export function matchesJournals(journal: string, f: Filters): boolean {
  return f.journals.length === 0 || f.journals.includes(journal);
}

// ---- keyword matching ------------------------------------------------------

/** Search normal form: accent-free, lower-case, all dashes/hyphens/punctuation/spaces -> single space. */
export function normalizeForSearch(s: string): string {
  return foldWords(s);
}

const FIELD_SEP = '\u0000'; // not a letter/digit, so it is a word boundary and phrases never span fields
const haystacks = new WeakMap<object, string>();

function haystack(p: Paper): string {
  let h = haystacks.get(p);
  if (h === undefined) {
    h = [p.title, p.abstract ?? '', ...p.keywords, ...p.topics].map(normalizeForSearch).join(FIELD_SEP);
    haystacks.set(p, h);
  }
  return h;
}

const WORD = '[\\p{L}\\p{N}]';
const termCache = new Map<string, RegExp | null>();

/** Compile one user term; null when it has no searchable characters. */
export function compileTerm(raw: string): RegExp | null {
  let re = termCache.get(raw);
  if (re !== undefined) return re;
  const wildcard = /\*\s*$/.test(raw);
  const norm = normalizeForSearch(raw.replace(/\*+\s*$/, ''));
  if (!norm) re = null;
  else {
    const body = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = new RegExp(`(?<!${WORD})${body}${wildcard ? '' : `(?!${WORD})`}`, 'u');
  }
  if (termCache.size > 500) termCache.clear();
  termCache.set(raw, re);
  return re;
}

function compileAll(terms: readonly string[]): RegExp[] {
  return terms.map(compileTerm).filter((r): r is RegExp => r !== null);
}

export function matchesKeywords(p: Paper, f: Pick<Filters, 'include' | 'exclude'>): boolean {
  const inc = compileAll(f.include);
  const exc = compileAll(f.exclude);
  if (inc.length === 0 && exc.length === 0) return true;
  const h = haystack(p);
  if (exc.some((r) => r.test(h))) return false;
  return inc.length === 0 || inc.some((r) => r.test(h));
}

export function matchesAuthors(p: Paper, f: Pick<Filters, 'authors'>): boolean {
  const followed = f.authors.map(authorKey).filter((k) => k.last);
  if (followed.length === 0) return true;
  return p.authors.some((a) => {
    const k = authorKey(a);
    return followed.some((w) => sameAuthor(w, k));
  });
}

export function matchesCategories(p: Paper, f: Pick<Filters, 'categories'>): boolean {
  if (!f.categories?.length) return true;
  const cats = categorize(p);
  return f.categories.some((c) => cats.includes(c));
}

export function matchesPaper(p: Paper, f: Filters, r: DateRange): boolean {
  return (
    matchesJournals(p.journal, f) &&
    dateInRange(p.date, r) &&
    (!f.onlyImages || cardImage(p).url !== null) &&
    matchesKeywords(p, f) &&
    matchesAuthors(p, f) &&
    matchesCategories(p, f)
  );
}

export function filterPapers(papers: readonly Paper[], f: Filters, now: Date): Paper[] {
  const r = resolveRange(f, now);
  return papers.filter((p) => matchesPaper(p, f, r));
}

// ---- sorting ---------------------------------------------------------------

/** Small seeded PRNG (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Fisher-Yates on a copy; same seed + same input = same order. */
export function shuffleSeeded<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  const rnd = seededRandom(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const onlineTs = (p: Paper): number => {
  const t = Date.parse(p.online_at);
  return Number.isNaN(t) ? 0 : t;
};

/** Round-robin across journals, keeping each journal's own order (avoids long runs of one journal). */
export function interleaveByJournal(papers: readonly Paper[]): Paper[] {
  const groups = new Map<string, Paper[]>();
  for (const p of papers) {
    const g = groups.get(p.journal);
    if (g) g.push(p);
    else groups.set(p.journal, [p]);
  }
  const lists = [...groups.values()];
  const out: Paper[] = [];
  for (let i = 0; out.length < papers.length; i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}

/**
 * "newest": online_at desc. "images": within the day, papers with a graphical abstract first, each group
 * interleaved across journals (newest first per journal). "random": seeded shuffle.
 */
export function sortPapers(papers: readonly Paper[], mode: SortMode, seed: number): Paper[] {
  if (mode === 'random') return shuffleSeeded(papers, seed);
  const newest = [...papers].sort((a, b) => onlineTs(b) - onlineTs(a));
  if (mode === 'newest') return newest;
  const hasImage = (p: Paper) => cardImage(p).url !== null;
  return [...interleaveByJournal(newest.filter(hasImage)), ...interleaveByJournal(newest.filter((p) => !hasImage(p)))];
}

export interface PrepareOptions {
  /** DOIs to leave out (seen / dismissed snapshot taken when the feed was built). */
  hidden?: ReadonlySet<string>;
  seed: number;
  /** Identifies the day, so every day shuffles differently but reproducibly. */
  dayKey: string;
}

/** Everything a day file goes through before it reaches the feed: filter, hide, sort (within the day). */
export function prepareDay(papers: readonly Paper[], f: Filters, now: Date, o: PrepareOptions): Paper[] {
  const kept = filterPapers(papers, f, now).filter((p) => !o.hidden?.has(p.doi));
  return sortPapers(kept, f.sort, (o.seed ^ hashString(o.dayKey)) >>> 0);
}

/** Day order for the feed: newest first, or (random mode) a seeded shuffle of the days. */
export function orderDays(days: readonly DayEntry[], f: Filters, now: Date, seed: number): DayEntry[] {
  const sel = selectDays(days, f, now);
  return f.sort === 'random' ? shuffleSeeded(sel, seed) : sel;
}

/** Day files to load (newest first, as listed in the index) for the date window. */
export function selectDays(days: readonly DayEntry[], f: Filters, now: Date): DayEntry[] {
  const r = resolveRange(f, now);
  return days
    .filter((d) => dateInRange(d.date, r) && (!d.journals || f.journals.length === 0 || d.journals.some((j) => f.journals.includes(j))))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Switching to "custom" keeps the window the previous preset showed. */
export function toCustom(f: Filters, now: Date): Filters {
  const r = f.range === 'custom' ? { from: f.from, to: f.to } : resolveRange(f, now);
  return { ...f, range: 'custom', from: r.from, to: r.to };
}

export function isDefaultFilters(f: Filters): boolean {
  return filtersKey(f) === filtersKey(DEFAULT_FILTERS);
}

const MAX_TERMS = 50;

export function cleanTerms(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const t = x.trim().replace(/\s+/g, ' ').slice(0, 80);
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

/** Defensive parse of untrusted (persisted) filter state. Phase 1 states (journals + range only) still load. */
export function normalizeFilters(raw: unknown): Filters {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_FILTERS };
  const o = raw as Record<string, unknown>;
  const journals = Array.isArray(o.journals)
    ? [...new Set(o.journals.filter((j): j is string => typeof j === 'string'))]
    : [];
  const range: RangePreset = o.range === 'today' || o.range === '7d' || o.range === '30d' || o.range === 'custom' ? o.range : DEFAULT_FILTERS.range;
  const sort: SortMode = o.sort === 'newest' || o.sort === 'images' || o.sort === 'random' ? o.sort : DEFAULT_FILTERS.sort;
  return {
    journals,
    range,
    from: isDateString(o.from) ? o.from : null,
    to: isDateString(o.to) ? o.to : null,
    include: cleanTerms(o.include),
    exclude: cleanTerms(o.exclude),
    authors: cleanTerms(o.authors),
    categories: Array.isArray(o.categories) ? [...new Set(o.categories.filter((c): c is string => typeof c === 'string' && CATEGORY_IDS.has(c)))] : [],
    onlyImages: o.onlyImages === true,
    sort,
  };
}

const lowerSorted = (a: readonly string[]) => a.map((s) => s.toLowerCase()).sort();

/** Stable identity of a filter set (term/journal order and stale custom dates do not matter). */
export function filtersKey(f: Filters): string {
  return JSON.stringify([
    [...f.journals].sort(),
    f.range,
    f.range === 'custom' ? [f.from, f.to] : null,
    lowerSorted(f.include),
    lowerSorted(f.exclude),
    lowerSorted(f.authors),
    [...(f.categories ?? [])].sort(),
    f.onlyImages,
    f.sort,
  ]);
}

/** Compact human summary of the active (non-default) filters. */
export function summarizeFilters(f: Filters, journalName: (id: string) => string = (id) => id): string[] {
  const out: string[] = [];
  if (f.include.length) out.push(`Keywords: ${f.include.join(', ')}`);
  if (f.exclude.length) out.push(`Excluding: ${f.exclude.join(', ')}`);
  if (f.authors.length) out.push(`Authors: ${f.authors.length}`);
  if (f.categories?.length) out.push(f.categories.length <= 2 ? f.categories.map(categoryShort).join(', ') : `${f.categories.length} categories`);
  if (f.onlyImages) out.push('With graphical abstract');
  if (f.journals.length) out.push(f.journals.length <= 2 ? f.journals.map(journalName).join(', ') : `${f.journals.length} journals`);
  out.push(f.range === 'today' ? 'Today' : f.range === '7d' ? '7 days' : f.range === '30d' ? '30 days' : 'Custom dates');
  if (f.sort !== 'newest') out.push(SORT_LABELS[f.sort]);
  return out;
}
