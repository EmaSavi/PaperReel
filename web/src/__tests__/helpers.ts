import type { Paper } from '../types';

export function paper(over: Partial<Paper> = {}): Paper {
  return {
    doi: '10.1021/jacs.1',
    title: 'A title',
    journal: 'jacs',
    date: '2026-12-07',
    online_at: '2026-12-07T10:00:00Z',
    authors: [],
    abstract: null,
    keywords: [],
    topics: [],
    toc_image_url: null,
    image_source: null,
    url: 'https://doi.org/10.1021/jacs.1',
    type: 'article',
    sources: [],
    first_seen_at: '2026-12-07T10:00:00Z',
    ...over,
  };
}
