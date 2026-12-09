import { describe, expect, it } from 'vitest';
import { categorize } from '../categories';
import { DEFAULT_FILTERS, filterPapers, filtersKey, normalizeFilters, summarizeFilters } from '../filters';
import { paper } from './helpers';

const cats = (title: string, abstract: string | null = null, keywords: string[] = []) =>
  categorize({ title, abstract, keywords, topics: [] });

describe('categorize', () => {
  it('recognizes total synthesis', () => {
    expect(cats('Total Synthesis of Complex Nucleoside Antibiotics Ezomycin A1 and A2')).toContain('total-synthesis');
    expect(cats('Concise Formal Synthesis of (−)-Strychnine')).toContain('total-synthesis');
  });
  it('gives a named transformation in the title to methodology', () => {
    expect(cats('Synthesis of 1,4-Benzoxazepines via [4 + 3] Annulation of ortho-Vinylphenols')).toEqual(['methodology']);
    expect(cats('Site-Selective C(sp3)–H Bromination via Radical Relay')).toContain('methodology');
  });
  it('allows several categories', () => {
    const c = cats('Photoinduced Nickel-Catalyzed Enantioconvergent Synthesis of Allylic 1,3-Diols');
    expect(c).toEqual(expect.arrayContaining(['methodology', 'organometallic', 'photo-electro']));
  });
  it('does not take battery or water-splitting electrochemistry for organic electrochemistry', () => {
    expect(cats('An amorphous electrocatalyst enables stable hydrogen production from seawater')).not.toContain('photo-electro');
  });
  it('reads the abstract and keywords', () => {
    expect(cats('Rotaxane-based switches', 'We report host-guest complexes of a pillar[5]arene.')).toContain('supramolecular');
    expect(cats('A new route', null, ['drug discovery', 'kinase inhibitors'])).toContain('medchem');
  });
  it('can leave a paper without category', () => {
    expect(cats('Magnetic-field annealing of compositionally complex alloys')).toEqual([]);
  });
});

describe('category filter', () => {
  const a = paper({ doi: '10.1/a', title: 'Total Synthesis of Ezomycin A1' });
  const b = paper({ doi: '10.1/b', title: 'Supramolecular cages for anion recognition' });
  const now = new Date(`${a.date}T12:00:00Z`);
  it('keeps papers in any selected category', () => {
    const f = { ...DEFAULT_FILTERS, range: 'custom' as const, categories: ['total-synthesis'] };
    expect(filterPapers([a, b], f, now).map((p) => p.doi)).toEqual(['10.1/a']);
    expect(filterPapers([a, b], { ...f, categories: ['total-synthesis', 'supramolecular'] }, now)).toHaveLength(2);
    expect(filterPapers([a, b], { ...f, categories: [] }, now)).toHaveLength(2);
  });
  it('normalizes, keys and summarizes categories', () => {
    expect(normalizeFilters({ categories: ['green', 'nope', 'green', 3] }).categories).toEqual(['green']);
    expect(normalizeFilters({}).categories).toEqual([]);
    expect(filtersKey({ ...DEFAULT_FILTERS, categories: ['green', 'medchem'] })).toBe(filtersKey({ ...DEFAULT_FILTERS, categories: ['medchem', 'green'] }));
    expect(summarizeFilters({ ...DEFAULT_FILTERS, categories: ['green'] })).toContain('Green');
  });
});
