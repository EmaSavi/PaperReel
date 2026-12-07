import { describe, expect, it } from 'vitest';
import { abbreviateAuthor, cardChips, formatAuthors, relativeDate, shortDate } from '../format';

describe('abbreviateAuthor', () => {
  it.each([
    ['Jane Q. Smith', 'J. Q. Smith'],
    ['Li Wei', 'L. Wei'],
    ['Jean-Pierre Dupont', 'J.-P. Dupont'],
    ['Ludwig van Beethoven', 'L. van Beethoven'],
    ['Ana Maria de la Cruz', 'A. M. de la Cruz'],
    ['Smith, Jane Q.', 'J. Q. Smith'],
    ['J. Q. Smith', 'J. Q. Smith'],
    ['JQ Smith', 'J. Q. Smith'],
    ['John A. Smith Jr.', 'J. A. Smith Jr.'],
    ['José María García', 'J. M. García'],
    ['  Madonna ', 'Madonna'],
    ['émile zola', 'É. zola'],
    ['', ''],
  ])('%s -> %s', (input, expected) => expect(abbreviateAuthor(input)).toBe(expected));
});

describe('formatAuthors', () => {
  const n = (k: number) => Array.from({ length: k }, (_, i) => `Given${i} Fam${i}`);
  it('lists everyone up to four authors', () => {
    expect(formatAuthors([])).toBe('');
    expect(formatAuthors(['Jane Q. Smith'])).toBe('J. Q. Smith');
    expect(formatAuthors(n(4))).toBe('G. Fam0, G. Fam1, G. Fam2, G. Fam3');
  });
  it('first 3 + ellipsis + last when long', () => {
    expect(formatAuthors(n(5))).toBe('G. Fam0, G. Fam1, G. Fam2, …, G. Fam4');
    expect(formatAuthors(['Jane Q. Smith', 'Li Wei', 'A B', 'C D', 'E F', 'Zed Last'])).toBe('J. Q. Smith, L. Wei, A. B, …, Z. Last');
  });
});

describe('relativeDate', () => {
  const now = new Date('2026-12-07T09:00:00Z');
  it('today / yesterday / N days ago', () => {
    expect(relativeDate('2026-12-07', now)).toBe('today');
    expect(relativeDate('2026-12-08', now)).toBe('today'); // clock skew: never "in the future"
    expect(relativeDate('2026-12-06', now)).toBe('yesterday');
    expect(relativeDate('2026-12-05', now)).toBe('2 days ago');
    expect(relativeDate('2026-12-01', now)).toBe('6 days ago');
  });
  it('short date from a week on, with year only when different', () => {
    expect(relativeDate('2026-11-30', now)).toBe('Nov 30');
    expect(relativeDate('2025-03-02', now)).toBe('Mar 2, 2025');
    expect(shortDate('2026-01-09', now)).toBe('Jan 9');
  });
  it('uses UTC day boundaries', () => {
    expect(relativeDate('2026-12-07', new Date('2026-12-07T23:59:59Z'))).toBe('today');
    expect(relativeDate('2026-12-07', new Date('2026-12-08T00:00:00Z'))).toBe('yesterday');
  });
  it('passes garbage through', () => expect(relativeDate('soon', now)).toBe('soon'));
});

describe('cardChips', () => {
  it('keywords first, then topics, deduped, max 4', () => {
    expect(cardChips({ keywords: ['a', 'B'], topics: ['b', 'C', 'D', 'E'] })).toEqual(['a', 'B', 'C', 'D']);
    expect(cardChips({ keywords: [], topics: [] })).toEqual([]);
  });
});
