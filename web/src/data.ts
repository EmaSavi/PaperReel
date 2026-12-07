import type { DayEntry, FeedIndex, Paper } from './types';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class DataError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DataError';
  }
}

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Fill defaults so the UI never has to null-check collections. */
export function normalizePaper(raw: Partial<Paper> & { doi: string }): Paper {
  const doi = str(raw.doi).toLowerCase();
  return {
    doi,
    title: str(raw.title).trim() || '(untitled)',
    journal: str(raw.journal),
    date: str(raw.date),
    online_at: str(raw.online_at, str(raw.date) ? `${raw.date}T00:00:00Z` : ''),
    authors: strs(raw.authors),
    abstract: typeof raw.abstract === 'string' && raw.abstract.trim() ? raw.abstract.trim() : null,
    keywords: strs(raw.keywords),
    topics: strs(raw.topics),
    toc_image_url: typeof raw.toc_image_url === 'string' && raw.toc_image_url ? raw.toc_image_url : null,
    image_source: raw.image_source === 'rss' || raw.image_source === 'page' ? raw.image_source : null,
    url: str(raw.url, `https://doi.org/${doi}`),
    type: raw.type === 'preprint' ? 'preprint' : 'article',
    sources: strs(raw.sources),
    first_seen_at: str(raw.first_seen_at),
  };
}

const ts = (p: Paper): number => {
  const t = Date.parse(p.online_at);
  return Number.isNaN(t) ? 0 : t;
};

/** Merge by DOI (incoming wins) and sort newest first. */
export function mergePapers(existing: readonly Paper[], incoming: readonly Paper[]): Paper[] {
  const byDoi = new Map<string, Paper>();
  for (const p of existing) byDoi.set(p.doi, p);
  for (const p of incoming) byDoi.set(p.doi, p);
  return [...byDoi.values()].sort((a, b) => ts(b) - ts(a));
}

/** Append without reordering what the user may already be looking at; skips known DOIs. */
export function appendUnique(existing: readonly Paper[], incoming: readonly Paper[]): Paper[] {
  const seen = new Set(existing.map((p) => p.doi));
  const out = [...existing];
  for (const p of incoming) {
    if (!seen.has(p.doi)) {
      seen.add(p.doi);
      out.push(p);
    }
  }
  return out;
}

export interface DataClient {
  loadIndex(): Promise<FeedIndex>;
  loadDay(day: DayEntry): Promise<Paper[]>;
  /** Synchronous view of all day files resolved so far. */
  loadedPapers(): Paper[];
  clear(): void;
}

export function createDataClient(baseUrl: string, fetchFn: FetchLike = (i, init) => fetch(i, init)): DataClient {
  let indexPromise: Promise<FeedIndex> | null = null;
  const dayPromises = new Map<string, Promise<Paper[]>>();
  const resolved = new Map<string, Paper[]>();

  async function getJson(url: string, init?: RequestInit): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchFn(url, init);
    } catch {
      throw new DataError(`Network error while loading ${url}`, undefined);
    }
    if (!res.ok) throw new DataError(`Request failed (${res.status}) for ${url}`, res.status);
    try {
      return await res.json();
    } catch {
      throw new DataError(`Invalid JSON in ${url}`);
    }
  }

  return {
    loadIndex() {
      if (!indexPromise) {
        const p = (async () => {
          const raw = (await getJson(joinUrl(baseUrl, 'index.json'), { cache: 'no-cache' })) as Partial<FeedIndex>;
          if (!raw || !Array.isArray(raw.days) || !Array.isArray(raw.journals)) throw new DataError('Malformed index.json');
          return raw as FeedIndex;
        })();
        indexPromise = p;
        p.catch(() => {
          if (indexPromise === p) indexPromise = null; // failures are never cached
        });
      }
      return indexPromise;
    },

    loadDay(day) {
      const key = `${day.file}|${day.updated_at}`;
      let p = dayPromises.get(key);
      if (!p) {
        const v = day.updated_at ? `?v=${encodeURIComponent(day.updated_at)}` : '';
        const created: Promise<Paper[]> = (async () => {
          const raw = await getJson(joinUrl(baseUrl, day.file) + v);
          if (!Array.isArray(raw)) throw new DataError(`Malformed day file ${day.file}`);
          const papers = raw.filter((x) => x && typeof x === 'object' && typeof x.doi === 'string').map(normalizePaper);
          resolved.set(key, papers);
          return papers;
        })();
        p = created;
        dayPromises.set(key, created);
        created.catch(() => {
          if (dayPromises.get(key) === created) dayPromises.delete(key);
        });
      }
      return p;
    },

    loadedPapers() {
      return [...resolved.values()].flat();
    },

    clear() {
      indexPromise = null;
      dayPromises.clear();
      resolved.clear();
    },
  };
}

export const DATA_URL: string = import.meta.env.VITE_DATA_URL || './data';
export const dataClient: DataClient = createDataClient(DATA_URL);
