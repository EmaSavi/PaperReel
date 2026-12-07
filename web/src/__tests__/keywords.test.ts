import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, compileTerm, matchesAuthors, matchesKeywords, normalizeForSearch, type Filters } from '../filters';
import { paper } from './helpers';

const f = (o: Partial<Filters>): Filters => ({ ...DEFAULT_FILTERS, ...o });
const kw = (p: Parameters<typeof paper>[0], inc: string[], exc: string[] = []) => matchesKeywords(paper(p), f({ include: inc, exclude: exc }));

describe('normalizeForSearch', () => {
  it('unifies dashes, hyphens, spaces, case and accents', () => {
    const forms = ['C–H activation', 'C-H activation', 'C—H  activation', 'c‑h Activation', 'C H activation', 'C−H activation'];
    expect(new Set(forms.map(normalizeForSearch)).size).toBe(1);
    expect(normalizeForSearch('Müller’s CO₂ café')).toBe('muller s co2 cafe');
  });
});

describe('keyword matching', () => {
  const p = { title: 'Late-stage C–H Activation with Palladium', abstract: 'We report photoredox catalysis.', keywords: ['asymmetric catalysis'], topics: ['Organometallic Chemistry'] };

  it('matches dash variants in either direction', () => {
    expect(kw(p, ['C-H activation'])).toBe(true);
    expect(kw(p, ['C–H activation'])).toBe(true);
    expect(kw(p, ['C H activation'])).toBe(true);
    expect(kw({ title: 'C-H activation' }, ['C–H  activation'])).toBe(true);
    expect(kw(p, ['late stage'])).toBe(true);
  });
  it('searches title, abstract, keywords and topics case-insensitively', () => {
    expect(kw(p, ['PALLADIUM'])).toBe(true);
    expect(kw(p, ['photoredox catalysis'])).toBe(true);
    expect(kw(p, ['asymmetric'])).toBe(true);
    expect(kw(p, ['organometallic chemistry'])).toBe(true);
    expect(kw(p, ['rhodium'])).toBe(false);
  });
  it('requires word boundaries at both ends of a phrase', () => {
    expect(kw({ title: 'Nickel catalysis' }, ['cat'])).toBe(false);
    expect(kw({ title: 'Nickel catalysis' }, ['nickel cat'])).toBe(false);
    expect(kw({ title: 'Nickel catalysis' }, ['ickel catalysis'])).toBe(false);
    expect(kw({ title: 'Nickel catalysis' }, ['nickel catalysis'])).toBe(true);
    expect(kw({ title: 'Metal-organic frameworks' }, ['organic'])).toBe(true);
  });
  it('does not match phrases spanning two fields', () => {
    expect(kw({ title: 'Nickel', abstract: 'catalysis works' }, ['nickel catalysis'])).toBe(false);
    expect(kw({ title: 'Cross', keywords: ['coupling'] }, ['cross coupling'])).toBe(false);
  });
  it('supports a trailing wildcard (prefix match)', () => {
    expect(kw({ title: 'Enantioselective synthesis' }, ['enantio*'])).toBe(true);
    expect(kw({ title: 'Photoredox/Chiral acid' }, ['photoredox*'])).toBe(true);
    expect(kw({ title: 'Nonphotoredox' }, ['photoredox*'])).toBe(false); // still a left boundary
    expect(kw({ title: 'Enantioselective' }, ['enantio'])).toBe(false);
    expect(kw({ title: 'C-H activation' }, ['c h activ*'])).toBe(true);
  });
  it('include is OR, exclude is NOT, empty include = everything', () => {
    expect(kw({ title: 'Alpha' }, ['beta', 'alpha'])).toBe(true);
    expect(kw({ title: 'Alpha' }, ['beta', 'gamma'])).toBe(false);
    expect(kw({ title: 'Alpha' }, [])).toBe(true);
    expect(kw({ title: 'A review of alpha' }, ['alpha'], ['review'])).toBe(false);
    expect(kw({ title: 'Alpha' }, [], ['review', 'beta'])).toBe(true);
    expect(kw({ title: 'Alpha beta' }, [], ['review', 'beta'])).toBe(false);
  });
  it('ignores empty / symbol-only terms and handles regex characters', () => {
    expect(compileTerm('***')).toBeNull();
    expect(kw({ title: 'Alpha' }, ['', '  '])).toBe(true);
    expect(kw({ title: 'Cu(I)-catalysed' }, ['cu(i)'])).toBe(true);
    expect(kw({ title: 'x' }, ['((('])).toBe(true); // nothing searchable: ignored, not an error
  });
});

describe('author matching', () => {
  const by = (...authors: string[]) => paper({ authors });
  const m = (p: ReturnType<typeof by>, ...followed: string[]) => matchesAuthors(p, f({ authors: followed }));

  it('empty follow list matches everything', () => {
    expect(m(by('A B'))).toBe(true);
  });
  it('matches last name + first initial across name formats', () => {
    const p = by('Jane Q. Smith', 'Li Wei');
    expect(m(p, 'J. Q. Smith')).toBe(true);
    expect(m(p, 'Jane Q. Smith')).toBe(true);
    expect(m(p, 'Smith, Jane')).toBe(true);
    expect(m(p, 'J Smith')).toBe(true);
    expect(m(p, 'JQ Smith')).toBe(true);
    expect(m(p, 'Smith')).toBe(true); // surname only
    expect(m(p, 'K. Smith')).toBe(false);
    expect(m(p, 'J. R. Smith')).toBe(false); // conflicting middle initial
    expect(m(p, 'Jane Smithson')).toBe(false);
    expect(m(by('Jane Smith'), 'J. Q. Smith')).toBe(true); // paper lacks middle initial
  });
  it('ignores accents and case', () => {
    expect(m(by('Tobias Müller'), 'T. Muller')).toBe(true);
    expect(m(by('Tobias Muller'), 'tobias müller')).toBe(true);
    expect(m(by('Łukasz Nowak'), 'L. Nowak')).toBe(true);
    expect(m(by('René Gómez'), 'Rene Gomez')).toBe(true);
  });
  it('handles hyphenated names, particles and suffixes', () => {
    expect(m(by('Maria Garcia-Lopez'), 'M. García-López')).toBe(true);
    expect(m(by('Maria Garcia-Lopez'), 'M. Garcia Lopez')).toBe(true);
    expect(m(by('Maria Garcia-Lopez'), 'M. Lopez')).toBe(false);
    expect(m(by('Jean-Pierre Dupont'), 'J.-P. Dupont')).toBe(true);
    expect(m(by('Jean-Pierre Dupont'), 'J. Dupont')).toBe(true);
    expect(m(by('Ludwig van Beethoven'), 'L. Beethoven')).toBe(true);
    expect(m(by('Ludwig van Beethoven'), 'van Beethoven, Ludwig')).toBe(true);
    expect(m(by('John A. Smith Jr.'), 'J. A. Smith')).toBe(true);
  });
  it('any followed author in the list is enough', () => {
    expect(m(by('A. One', 'B. Two', 'C. Three'), 'X. Nobody', 'C. Three')).toBe(true);
    expect(m(by('A. One'), 'X. Nobody', 'Y. Other')).toBe(false);
  });
});
