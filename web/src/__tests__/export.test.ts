import { describe, expect, it } from 'vitest';
import { citationKeys, escapeBibtex, lastFirst, toBibTeX, toRIS } from '../export';
import { matchesSavedQuery } from '../savedSearch';
import { paper } from './helpers';

const jname = (id: string) => (({ jacs: 'Journal of the American Chemical Society', chemrxiv: 'ChemRxiv' }) as Record<string, string>)[id] ?? id;
const p1 = paper({
  doi: '10.1021/jacs.1',
  title: 'Photoredox & C–H Activation: 100% Yield with {Pd} in H_2O #1',
  authors: ['Jane Q. Smith', 'Tobias Müller', 'Ludwig van Beethoven', 'John A. Smith Jr.', 'Li Wei'],
  date: '2026-12-07',
  abstract: 'We report 50% yield.\nSecond line with $x$.',
  keywords: ['photoredox'],
});

describe('helpers', () => {
  it('lastFirst', () => {
    expect(lastFirst('Jane Q. Smith')).toBe('Smith, Jane Q.');
    expect(lastFirst('Ludwig van Beethoven')).toBe('van Beethoven, Ludwig');
    expect(lastFirst('John A. Smith Jr.')).toBe('Smith, Jr., John A.');
    expect(lastFirst('Smith, Jane')).toBe('Smith, Jane');
    expect(lastFirst('Madonna')).toBe('Madonna');
  });
  it('escapeBibtex escapes specials, keeps UTF-8', () => {
    expect(escapeBibtex('A & B 50% $5 #1 x_y {z}')).toBe('A \\& B 50\\% \\$5 \\#1 x\\_y \\{z\\}');
    expect(escapeBibtex('Müller – naïve ⁺ α')).toBe('Müller – naïve ⁺ α');
    expect(escapeBibtex('a\\b')).toBe('a\\textbackslash{}b');
  });
});

describe('citation keys', () => {
  it('FirstAuthorLastNameYEARfirstTitleWord, ASCII, skipping articles', () => {
    expect(citationKeys([paper({ authors: ['Tobias Müller'], date: '2026-01-02', title: 'The Art of C–H' })])).toEqual(['Muller2026art']);
    expect(citationKeys([paper({ authors: ['Maria Garcia-Lopez'], date: '2025-05-05', title: 'Photoredox catalysis' })])).toEqual(['GarciaLopez2025photoredox']);
    expect(citationKeys([paper({ authors: [], date: '2025-05-05', title: 'Nickel' })])).toEqual(['Anon2025nickel']);
    expect(citationKeys([paper({ authors: ['Ludwig van Beethoven'], date: '2026-01-01', title: 'Ode' })])).toEqual(['vanBeethoven2026ode']);
  });
  it('deduplicates with a, b, c and is stable', () => {
    const mk = (doi: string) => paper({ doi, authors: ['A Smith'], date: '2026-01-01', title: 'Catalysis one' });
    const list = [mk('1'), mk('2'), mk('3')];
    expect(citationKeys(list)).toEqual(['Smith2026catalysis', 'Smith2026catalysisa', 'Smith2026catalysisb']);
    expect(citationKeys(list)).toEqual(citationKeys(list));
    const many = Array.from({ length: 28 }, (_, i) => mk(String(i)));
    const k = citationKeys(many);
    expect(new Set(k).size).toBe(28);
    expect(k[26]).toBe('Smith2026catalysisz');
    expect(k[27]).toBe('Smith2026catalysisaa');
  });
});

describe('toBibTeX', () => {
  const out = toBibTeX([p1], { journalName: jname });
  it('has the required fields with escaping', () => {
    expect(out.startsWith('@article{Smith2026photoredox,\n')).toBe(true);
    expect(out).toContain('author = {Smith, Jane Q. and Müller, Tobias and van Beethoven, Ludwig and Smith, Jr., John A. and Wei, Li}');
    expect(out).toContain('title = {Photoredox \\& C–H Activation: 100\\% Yield with \\{Pd\\} in H\\_2O \\#1}');
    expect(out).toContain('journal = {Journal of the American Chemical Society}');
    expect(out).toContain('year = {2026}');
    expect(out).toContain('doi = {10.1021/jacs.1}');
    expect(out).toContain('url = {https://doi.org/10.1021/jacs.1}');
    expect(out).not.toContain('abstract');
  });
  it('abstract only on request, escaped and single-line', () => {
    const o = toBibTeX([p1], { journalName: jname, includeAbstract: true });
    expect(o).toContain('abstract = {We report 50\\% yield. Second line with \\$x\\$.}');
  });
  it('preprints become @misc', () => {
    const o = toBibTeX([paper({ type: 'preprint', journal: 'chemrxiv', doi: '10.26434/x', authors: ['A B'], title: 'T' })], { journalName: jname });
    expect(o).toContain('@misc{');
    expect(o).toContain('howpublished = {ChemRxiv}');
    expect(o).toContain('note = {Preprint}');
    expect(o).not.toContain('journal =');
  });
  it('multiple entries are blank-line separated; empty input = empty string', () => {
    expect(toBibTeX([p1, paper({ doi: '2' })]).trim().split('\n\n')).toHaveLength(2);
    expect(toBibTeX([])).toBe('');
  });
});

describe('toRIS', () => {
  const lines = toRIS([p1], { journalName: jname }).split('\r\n');
  it('emits TY JOUR, one AU per author, TI, JO, PY, DA, DO, UR, AB, ER', () => {
    expect(lines[0]).toBe('TY  - JOUR');
    expect(lines.filter((l) => l.startsWith('AU  - '))).toEqual(['AU  - Smith, Jane Q.', 'AU  - Müller, Tobias', 'AU  - van Beethoven, Ludwig', 'AU  - Smith, Jr., John A.', 'AU  - Wei, Li']);
    expect(lines).toContain('TI  - Photoredox & C–H Activation: 100% Yield with {Pd} in H_2O #1'); // no LaTeX escaping in RIS
    expect(lines).toContain('JO  - Journal of the American Chemical Society');
    expect(lines).toContain('PY  - 2026');
    expect(lines).toContain('DA  - 2026/12/07');
    expect(lines).toContain('DO  - 10.1021/jacs.1');
    expect(lines).toContain('UR  - https://doi.org/10.1021/jacs.1');
    expect(lines).toContain('AB  - We report 50% yield. Second line with $x$.');
    expect(lines.filter((l) => l.trim() === 'ER  -')).toHaveLength(1);
  });
  it('preprints use GEN with T2', () => {
    const l = toRIS([paper({ type: 'preprint', journal: 'chemrxiv', authors: ['A B'] })], { journalName: jname }).split('\r\n');
    expect(l[0]).toBe('TY  - GEN');
    expect(l).toContain('T2  - ChemRxiv');
    expect(l.some((x) => x.startsWith('JO  - '))).toBe(false);
  });
  it('can omit abstracts; each record ends with ER', () => {
    const t = toRIS([p1, p1], { includeAbstract: false });
    expect(t).not.toContain('AB  - ');
    expect(t.match(/ER {2}-/g)).toHaveLength(2);
  });
});

describe('saved search', () => {
  const p = paper({ title: 'Nickel catalysis', authors: ['Tobias Müller'], journal: 'jacs', doi: '10.1021/jacs.123', keywords: ['cross-coupling'] });
  it('every word must match title/authors/journal/doi/keywords (accent-insensitive)', () => {
    expect(matchesSavedQuery(p, '', '')).toBe(true);
    expect(matchesSavedQuery(p, 'nickel muller', '')).toBe(true);
    expect(matchesSavedQuery(p, 'american chemical', 'Journal of the American Chemical Society')).toBe(true);
    expect(matchesSavedQuery(p, 'jacs.123', '')).toBe(true);
    expect(matchesSavedQuery(p, '10.1021/jacs', '')).toBe(true);
    expect(matchesSavedQuery(p, 'cross coupling', '')).toBe(true);
    expect(matchesSavedQuery(p, 'nickel palladium', '')).toBe(false);
  });
});
