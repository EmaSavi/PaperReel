import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, addDays, dateInRange, filterPapers, filtersKey, normalizeFilters, resolveRange, selectDays, toCustom, type Filters } from '../filters';
import { paper } from './helpers';

const f = (o: Partial<Filters>): Filters => ({ ...DEFAULT_FILTERS, ...o });
const NOW = new Date('2026-12-07T12:00:00Z');

describe('resolveRange', () => {
  it('today / 7d / 30d are inclusive UTC windows', () => {
    expect(resolveRange(f({ range: 'today' }), NOW)).toEqual({ from: '2026-12-07', to: '2026-12-07' });
    expect(resolveRange(f({ range: '7d' }), NOW)).toEqual({ from: '2026-12-01', to: '2026-12-07' });
    expect(resolveRange(f({ range: '30d' }), NOW)).toEqual({ from: '2026-11-08', to: '2026-12-07' });
  });
  it('flips at the UTC day boundary', () => {
    expect(resolveRange(f({ range: 'today' }), new Date('2026-12-07T23:59:59.999Z')).to).toBe('2026-12-07');
    expect(resolveRange(f({ range: 'today' }), new Date('2026-12-08T00:00:00.000Z')).to).toBe('2026-12-08');
  });
  it('uses the UTC day regardless of the offset the instant is written in', () => {
    // 23:30 in UTC-5 on Dec 7 is already Dec 8 in UTC
    expect(resolveRange(f({ range: 'today' }), new Date('2026-12-07T23:30:00-05:00')).from).toBe('2026-12-08');
    // 01:30 in UTC+3 on Dec 8 is still Dec 7 in UTC
    expect(resolveRange(f({ range: 'today' }), new Date('2026-12-08T01:30:00+03:00')).from).toBe('2026-12-07');
  });
  it('crosses month/year boundaries', () => {
    expect(resolveRange(f({ range: '7d' }), new Date('2027-01-03T00:00:00Z')).from).toBe('2026-12-28');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
  });
  it('custom: open bounds, swapped bounds and invalid dates', () => {
    expect(resolveRange(f({ range: 'custom', from: '2026-12-01', to: null }), NOW)).toEqual({ from: '2026-12-01', to: null });
    expect(resolveRange(f({ range: 'custom', from: '2026-12-05', to: '2026-12-02' }), NOW)).toEqual({ from: '2026-12-02', to: '2026-12-05' });
    expect(resolveRange(f({ range: 'custom', from: 'nope', to: '2026-02-30' }), NOW)).toEqual({ from: null, to: null });
  });
});

describe('filterPapers', () => {
  const papers = [
    paper({ doi: 'a', journal: 'jacs', date: '2026-12-07' }),
    paper({ doi: 'b', journal: 'angew', date: '2026-12-01' }),
    paper({ doi: 'c', journal: 'chemsci', date: '2026-11-30' }),
    paper({ doi: 'd', journal: 'jacs', date: '2026-11-08' }),
    paper({ doi: 'e', journal: 'jacs', date: '2026-11-07' }),
  ];
  const dois = (x: { doi: string }[]) => x.map((p) => p.doi);
  it('presets', () => {
    expect(dois(filterPapers(papers, f({ range: 'today' }), NOW))).toEqual(['a']);
    expect(dois(filterPapers(papers, f({ range: '7d' }), NOW))).toEqual(['a', 'b']); // Dec 1 is the first day
    expect(dois(filterPapers(papers, f({ range: '30d' }), NOW))).toEqual(['a', 'b', 'c', 'd']); // Nov 8 in, Nov 7 out
  });
  it('journals: empty = all, otherwise any-of', () => {
    expect(filterPapers(papers, f({ range: '30d', journals: [] }), NOW)).toHaveLength(4);
    expect(dois(filterPapers(papers, f({ range: '30d', journals: ['jacs', 'chemsci'] }), NOW))).toEqual(['a', 'c', 'd']);
  });
  it('custom range is inclusive on both ends', () => {
    const r = f({ range: 'custom', from: '2026-11-30', to: '2026-12-01' });
    expect(dois(filterPapers(papers, r, NOW))).toEqual(['b', 'c']);
    expect(dois(filterPapers(papers, f({ range: 'custom', from: '2026-12-01', to: null }), NOW))).toEqual(['a', 'b']);
  });
  it('dateInRange handles open bounds', () => {
    expect(dateInRange('1999-01-01', { from: null, to: null })).toBe(true);
  });
});

describe('selectDays', () => {
  const days = [
    { date: '2026-12-07', file: 'a', count: 1, updated_at: '' },
    { date: '2026-12-03', file: 'b', count: 1, updated_at: '' },
    { date: '2026-11-01', file: 'c', count: 1, updated_at: '' },
  ];
  it('keeps days inside the window, newest first', () => {
    expect(selectDays(days, f({ range: '7d' }), NOW).map((d) => d.file)).toEqual(['a', 'b']);
    expect(selectDays([...days].reverse(), f({ range: '30d' }), NOW).map((d) => d.file)).toEqual(['a', 'b']);
  });
  it('uses per-day journals when the index provides them', () => {
    const withJ = [{ ...days[0], journals: ['jacs'] }, { ...days[1], journals: ['angew'] }];
    expect(selectDays(withJ, f({ range: '7d', journals: ['angew'] }), NOW).map((d) => d.file)).toEqual(['b']);
  });
});

describe('persistence helpers', () => {
  it('normalizeFilters sanitizes junk', () => {
    expect(normalizeFilters(null)).toEqual(DEFAULT_FILTERS);
    expect(normalizeFilters({ journals: ['jacs', 3, 'jacs'], range: 'bogus', from: 'x', to: '2026-12-01' })).toEqual({ ...DEFAULT_FILTERS, journals: ['jacs'], to: '2026-12-01' });
  });
  it('toCustom keeps the window of the previous preset', () => {
    expect(toCustom(f({ range: '7d' }), NOW)).toMatchObject({ range: 'custom', from: '2026-12-01', to: '2026-12-07' });
  });
  it('filtersKey ignores journal order and stale custom dates', () => {
    expect(filtersKey(f({ journals: ['b', 'a'] }))).toBe(filtersKey(f({ journals: ['a', 'b'] })));
    expect(filtersKey(f({ range: '7d', from: '2026-01-01' }))).toBe(filtersKey(f({ range: '7d' })));
  });
});

import { withDefaultJournals, DEFAULT_FILTERS as DF } from '../filters';
describe('withDefaultJournals', () => {
  const cat = [{ id: 'jacs', default: true }, { id: 'chemrxiv', default: false }, { id: 'angew', default: true }];
  it('empty selection = default journals only', () => {
    expect(withDefaultJournals({ ...DF, journals: [] }, cat).journals).toEqual(['jacs', 'angew']);
  });
  it('explicit selection wins', () => {
    expect(withDefaultJournals({ ...DF, journals: ['chemrxiv'] }, cat).journals).toEqual(['chemrxiv']);
  });
  it('no defaults in catalog = unchanged (all)', () => {
    expect(withDefaultJournals({ ...DF, journals: [] }, [{ id: 'x' }]).journals).toEqual([]);
  });
});

describe('archiveNote', () => {
  it('names journals kept longer than the retention', async () => {
    const { archiveNote } = await import('../filters');
    expect(archiveNote(null)).toBeNull();
    expect(archiveNote({ retention_days: 90, journals: [{ abbrev: 'JACS' }] })).toBe('Papers from the last 90 days.');
    expect(archiveNote({ retention_days: 90, journals: [{ abbrev: 'JACS' }, { abbrev: 'Org. Synth.', archive_days: 1095 }] })).toBe('Papers from the last 90 days (Org. Synth.: 3 years).');
    expect(archiveNote({ retention_days: 90, journals: [{ abbrev: 'X', archive_days: 180 }] })).toBe('Papers from the last 90 days (X: 180 days).');
  });
});
