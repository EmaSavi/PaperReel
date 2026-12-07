import { foldWords } from './authors';
import type { Paper } from './types';

/** Every whitespace-separated query word must appear in title, authors, journal (id/name), DOI or keywords. */
export function matchesSavedQuery(p: Paper, query: string, journalName: string): boolean {
  const words = foldWords(query).split(' ').filter(Boolean);
  if (words.length === 0) return true;
  const hay = foldWords([p.title, p.authors.join(' '), p.journal, journalName, p.doi, p.keywords.join(' '), p.topics.join(' ')].join(' '));
  const doiRaw = p.doi.toLowerCase();
  return words.every((w) => hay.includes(w) || doiRaw.includes(w));
}
