import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, filterPapers, filtersKey, isDefaultFilters, normalizeFilters, orderDays, prepareDay, shuffleSeeded, sortPapers, summarizeFilters, type Filters } from '../filters';
import { paper } from './helpers';

const NOW = new Date('2026-12-07T12:00:00Z');
const f = (o: Partial<Filters>): Filters => ({ ...DEFAULT_FILTERS, ...o });
const mk = (n: number, img: boolean) => paper({ doi: `d${n}`, online_at: `2026-12-07T${String(23 - n).padStart(2, '0')}:00:00Z`, toc_image_url: img ? `https://x/${n}.png` : null });
const day = [mk(0, false), mk(1, true), mk(2, false), mk(3, true), mk(4, false), mk(5, true), mk(6, false), mk(7, true)];
const dois = (x: { doi: string }[]) => x.map((p) => p.doi);

describe('sortPapers', () => {
  it('newest: online_at descending', () => {
    expect(dois(sortPapers([...day].reverse(), 'newest', 1))).toEqual(dois(day));
  });
  it('images first: stable within each group, newest first', () => {
    expect(dois(sortPapers(day, 'images', 1))).toEqual(['d1', 'd3', 'd5', 'd7', 'd0', 'd2', 'd4', 'd6']);
  });
  it('random: seeded, stable, a permutation, different for other seeds', () => {
    const a = dois(sortPapers(day, 'random', 42));
    expect(dois(sortPapers(day, 'random', 42))).toEqual(a);
    expect([...a].sort()).toEqual(dois(day).sort());
    expect(a).not.toEqual(dois(day));
    expect(dois(sortPapers(day, 'random', 43))).not.toEqual(a);
  });
  it('shuffle does not mutate the input', () => {
    const copy = [...day];
    shuffleSeeded(day, 7);
    expect(day).toEqual(copy);
  });
});

describe('only with graphical abstract', () => {
  it('drops papers without toc_image_url', () => {
    expect(dois(filterPapers(day, f({ onlyImages: true }), NOW))).toEqual(['d1', 'd3', 'd5', 'd7']);
  });
});

describe('prepareDay / orderDays', () => {
  it('filters, hides and sorts within the day; random is reproducible per seed and day', () => {
    const out = prepareDay(day, f({ sort: 'images' }), NOW, { hidden: new Set(['d1']), seed: 1, dayKey: '2026-12-07' });
    expect(dois(out)).toEqual(['d3', 'd5', 'd7', 'd0', 'd2', 'd4', 'd6']);
    const r1 = prepareDay(day, f({ sort: 'random' }), NOW, { seed: 9, dayKey: '2026-12-07' });
    expect(dois(prepareDay(day, f({ sort: 'random' }), NOW, { seed: 9, dayKey: '2026-12-07' }))).toEqual(dois(r1));
    expect(dois(prepareDay(day, f({ sort: 'random' }), NOW, { seed: 9, dayKey: '2026-12-06' }))).not.toEqual(dois(r1));
  });
  const days = ['2026-12-07', '2026-12-06', '2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02'].map((d) => ({ date: d, file: d, count: 1, updated_at: '' }));
  it('day order: newest first, shuffled (stable per seed) in random mode', () => {
    expect(orderDays(days, f({}), NOW, 1).map((d) => d.date)).toEqual(days.map((d) => d.date));
    const a = orderDays(days, f({ sort: 'random' }), NOW, 5).map((d) => d.date);
    expect(orderDays(days, f({ sort: 'random' }), NOW, 5).map((d) => d.date)).toEqual(a);
    expect([...a].sort()).toEqual(days.map((d) => d.date).sort());
  });
});

describe('filter state', () => {
  it('normalizeFilters upgrades Phase 1 state and cleans terms', () => {
    expect(normalizeFilters({ journals: ['jacs'], range: '30d' })).toEqual({ ...DEFAULT_FILTERS, journals: ['jacs'], range: '30d' });
    const n = normalizeFilters({ include: [' photoredox* ', 'Photoredox*', '', 3, 'C  H'], sort: 'random', onlyImages: true, authors: ['J. Smith'] });
    expect(n.include).toEqual(['photoredox*', 'C H']);
    expect(n).toMatchObject({ sort: 'random', onlyImages: true, authors: ['J. Smith'] });
    expect(normalizeFilters({ sort: 'weird' }).sort).toBe(DEFAULT_FILTERS.sort);
    expect(normalizeFilters({ sort: 'newest' }).sort).toBe('newest');
  });
  it('filtersKey ignores term order and case; isDefaultFilters', () => {
    expect(filtersKey(f({ include: ['B', 'a'] }))).toBe(filtersKey(f({ include: ['A', 'b'] })));
    expect(filtersKey(f({ sort: 'random' }))).not.toBe(filtersKey(f({})));
    expect(isDefaultFilters(f({}))).toBe(true);
    expect(isDefaultFilters(f({ onlyImages: true }))).toBe(false);
  });
  it('summarizeFilters lists what is active', () => {
    const s = summarizeFilters(f({ include: ['a'], exclude: ['b'], authors: ['x'], onlyImages: true, journals: ['jacs'], sort: 'images' }), () => 'JACS');
    expect(s).toEqual(['Keywords: a', 'Excluding: b', 'Authors: 1', 'With graphical abstract', 'JACS', '7 days', 'Newest, images first']);
  });
});

import { interleaveByJournal } from '../filters';
describe('interleaveByJournal', () => {
  it('round-robins journals and keeps per-journal order', () => {
    const mk = (doi: string, journal: string) => ({ doi, journal }) as never;
    const out = interleaveByJournal([mk('a1', 'a'), mk('a2', 'a'), mk('a3', 'a'), mk('b1', 'b'), mk('c1', 'c')]);
    expect(out.map((p: { doi: string }) => p.doi)).toEqual(['a1', 'b1', 'c1', 'a2', 'a3']);
  });
});
