/** BibTeX and RIS export of saved papers. Pure. */
import { foldWords, parseName, stripDiacritics } from './authors';
import type { Paper } from './types';

export interface ExportOptions {
  /** journal id -> full journal name (from index.json). Falls back to the id. */
  journalName?: (id: string) => string;
  includeAbstract?: boolean;
}

const ARTICLES = new Set(['a', 'an', 'the']);

export const paperYear = (p: Pick<Paper, 'date'>): string => /^\d{4}/.exec(p.date)?.[0] ?? '';

/** "Last, First" (suffix after a second comma). */
export function lastFirst(name: string): string {
  const n = parseName(name);
  const given = n.given.join(' ');
  if (!given) return n.last;
  return `${n.last}${n.suffix ? `, ${n.suffix}` : ''}, ${given}`;
}

/** ASCII-only key stem: FirstAuthorLastNameYEARfirstTitleWord. */
export function citationStem(p: Paper): string {
  const first = p.authors[0] ? parseName(p.authors[0]).last : '';
  const last = stripDiacritics(first).replace(/[^A-Za-z0-9]+/g, '') || 'Anon';
  const words = foldWords(p.title).split(' ').filter(Boolean);
  const word = words.find((w) => !ARTICLES.has(w)) ?? words[0] ?? '';
  return `${last}${paperYear(p)}${stripDiacritics(word).replace(/[^a-z0-9]/g, '')}`;
}

/** Stable keys in input order; later duplicates get a, b, c… (zz after z). */
export function citationKeys(papers: readonly Paper[]): string[] {
  const used = new Map<string, number>();
  return papers.map((p) => {
    const stem = citationStem(p);
    const n = used.get(stem) ?? 0;
    used.set(stem, n + 1);
    if (n === 0) return stem;
    let s = '';
    for (let i = n; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(97 + ((i - 1) % 26)) + s;
    return stem + s;
  });
}

const BIB_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

/** Escapes LaTeX specials; everything else (including non-ASCII) stays UTF-8. */
export function escapeBibtex(s: string): string {
  return s.replace(/[\\{}&%$#_~^]/g, (c) => BIB_ESCAPES[c]).replace(/\s+/g, ' ').trim();
}

export function toBibTeX(papers: readonly Paper[], o: ExportOptions = {}): string {
  const keys = citationKeys(papers);
  const jname = o.journalName ?? ((id: string) => id);
  return (
    papers
      .map((p, i) => {
        const preprint = p.type === 'preprint';
        const f: [string, string][] = [];
        if (p.authors.length) f.push(['author', p.authors.map((a) => escapeBibtex(lastFirst(a))).join(' and ')]);
        f.push(['title', escapeBibtex(p.title)]);
        f.push([preprint ? 'howpublished' : 'journal', escapeBibtex(jname(p.journal))]);
        if (paperYear(p)) f.push(['year', paperYear(p)]);
        f.push(['doi', p.doi]);
        f.push(['url', p.url || `https://doi.org/${p.doi}`]);
        if (preprint) f.push(['note', 'Preprint']);
        if (o.includeAbstract && p.abstract) f.push(['abstract', escapeBibtex(p.abstract)]);
        return `@${preprint ? 'misc' : 'article'}{${keys[i]},\n${f.map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}`;
      })
      .join('\n\n') + (papers.length ? '\n' : '')
  );
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function toRIS(papers: readonly Paper[], o: ExportOptions = {}): string {
  const jname = o.journalName ?? ((id: string) => id);
  const out: string[] = [];
  for (const p of papers) {
    const preprint = p.type === 'preprint';
    const line = (tag: string, v: string) => v && out.push(`${tag}  - ${oneLine(v)}`);
    line('TY', preprint ? 'GEN' : 'JOUR');
    for (const a of p.authors) line('AU', lastFirst(a));
    line('TI', p.title);
    line(preprint ? 'T2' : 'JO', jname(p.journal));
    line('PY', paperYear(p));
    if (/^\d{4}-\d{2}-\d{2}$/.test(p.date)) line('DA', p.date.replace(/-/g, '/'));
    line('DO', p.doi);
    line('UR', p.url || `https://doi.org/${p.doi}`);
    if (preprint) line('M3', 'preprint');
    if (o.includeAbstract !== false && p.abstract) line('AB', p.abstract);
    out.push('ER  - ', '');
  }
  return out.join('\r\n');
}
