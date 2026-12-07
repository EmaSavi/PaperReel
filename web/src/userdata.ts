/**
 * All user state, on this device only (Phase 3 will sync it).
 *
 * One versioned JSON document in localStorage (`paperreels:userdata`). Every record carries
 * `updated_at` (ISO UTC) so a later sync can merge per record, last-writer-wins. Removals of
 * saved papers / dismissals / feeds are kept as tombstones (`deleted: true`) until pruned, so a
 * sync can propagate them. Seen records are plain deletes (`seen_reset_at` records a bulk reset).
 *
 * Schema v1:
 *   saved:     { [doi]: { paper, saved_at, updated_at, deleted? } }
 *   dismissed: { [doi]: { ts, updated_at, deleted? } }
 *   seen:      { [doi]: { ts, updated_at } }
 *   feeds:     [{ id, name, filters, updated_at, deleted? }]   ("all" always exists)
 *   active:    { feed_id, updated_at }
 *   settings:  { hide_seen, updated_at }
 *   seen_reset_at: ISO | null
 *
 * The pure functions below take/return plain data (tested); `createUserStore` wraps them with
 * persistence + subscriptions for React (`useSyncExternalStore`).
 */
import { DEFAULT_FILTERS, normalizeFilters, type Filters } from './filters';
import type { Paper } from './types';

export const USERDATA_KEY = 'paperreels:userdata';
/** Phase 1 stored just the filters here; imported once into the "All" feed. */
export const LEGACY_FILTERS_KEY = 'paperreels:filters:v1';
export const SCHEMA_VERSION = 1;
export const PRUNE_DAYS = 120;
export const DEFAULT_FEED_ID = 'all';
export const DEFAULT_FEED_NAME = 'All';

export interface SavedRecord {
  paper: Paper;
  saved_at: string;
  updated_at: string;
  deleted?: boolean;
}
export interface MarkRecord {
  ts: string;
  updated_at: string;
  deleted?: boolean;
}
export interface FeedRecord {
  id: string;
  name: string;
  filters: Filters;
  updated_at: string;
  deleted?: boolean;
}
export interface UserData {
  version: typeof SCHEMA_VERSION;
  saved: Record<string, SavedRecord>;
  dismissed: Record<string, MarkRecord>;
  seen: Record<string, MarkRecord>;
  feeds: FeedRecord[];
  active: { feed_id: string; updated_at: string };
  settings: { hide_seen: boolean; updated_at: string };
  seen_reset_at: string | null;
}

const iso = (d: Date): string => d.toISOString();
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const validTs = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

export function emptyUserData(now: Date, filters: Filters = DEFAULT_FILTERS): UserData {
  const t = iso(now);
  return {
    version: SCHEMA_VERSION,
    saved: {},
    dismissed: {},
    seen: {},
    feeds: [{ id: DEFAULT_FEED_ID, name: DEFAULT_FEED_NAME, filters: normalizeFilters(filters), updated_at: t }],
    active: { feed_id: DEFAULT_FEED_ID, updated_at: t },
    settings: { hide_seen: true, updated_at: t },
    seen_reset_at: null,
  };
}

function sanitizePaper(raw: unknown): Paper | null {
  if (!isObj(raw) || typeof raw.doi !== 'string' || !raw.doi) return null;
  const s = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
  const a = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const doi = raw.doi.toLowerCase();
  return {
    doi,
    title: s(raw.title, '(untitled)'),
    journal: s(raw.journal),
    date: s(raw.date),
    online_at: s(raw.online_at),
    authors: a(raw.authors),
    abstract: typeof raw.abstract === 'string' ? raw.abstract : null,
    keywords: a(raw.keywords),
    topics: a(raw.topics),
    toc_image_url: typeof raw.toc_image_url === 'string' ? raw.toc_image_url : null,
    image_source: raw.image_source === 'rss' || raw.image_source === 'page' ? raw.image_source : null,
    url: s(raw.url, `https://doi.org/${doi}`),
    type: raw.type === 'preprint' ? 'preprint' : 'article',
    sources: a(raw.sources),
    first_seen_at: s(raw.first_seen_at),
  };
}

function sanitizeMarks(raw: unknown): Record<string, MarkRecord> {
  const out: Record<string, MarkRecord> = {};
  if (!isObj(raw)) return out;
  for (const [doi, v] of Object.entries(raw)) {
    if (typeof v === 'string' && validTs(v)) out[doi] = { ts: v, updated_at: v }; // tolerate bare timestamps
    else if (isObj(v) && validTs(v.ts)) {
      out[doi] = { ts: v.ts, updated_at: validTs(v.updated_at) ? v.updated_at : v.ts, ...(v.deleted === true ? { deleted: true } : {}) };
    }
  }
  return out;
}

/** Upgrade / repair anything read from storage. Never throws. `legacyFilters` = Phase 1 filter blob. */
export function migrateUserData(raw: unknown, now: Date, legacyFilters?: unknown): UserData {
  const t = iso(now);
  const base = emptyUserData(now, legacyFilters !== undefined ? normalizeFilters(legacyFilters) : DEFAULT_FILTERS);
  if (!isObj(raw)) return base;

  const saved: Record<string, SavedRecord> = {};
  if (isObj(raw.saved)) {
    for (const [doi, v] of Object.entries(raw.saved)) {
      if (!isObj(v)) continue;
      const paper = sanitizePaper(v.paper);
      if (!paper) continue;
      const saved_at = validTs(v.saved_at) ? v.saved_at : t;
      saved[paper.doi || doi] = { paper, saved_at, updated_at: validTs(v.updated_at) ? v.updated_at : saved_at, ...(v.deleted === true ? { deleted: true } : {}) };
    }
  }

  const feeds: FeedRecord[] = [];
  const ids = new Set<string>();
  if (Array.isArray(raw.feeds)) {
    for (const f of raw.feeds) {
      if (!isObj(f) || typeof f.id !== 'string' || !f.id || ids.has(f.id)) continue;
      ids.add(f.id);
      feeds.push({
        id: f.id,
        name: typeof f.name === 'string' && f.name.trim() ? f.name.trim().slice(0, 40) : f.id === DEFAULT_FEED_ID ? DEFAULT_FEED_NAME : 'Feed',
        filters: normalizeFilters(f.filters),
        updated_at: validTs(f.updated_at) ? f.updated_at : t,
        ...(f.deleted === true && f.id !== DEFAULT_FEED_ID ? { deleted: true } : {}),
      });
    }
  }
  if (!feeds.some((f) => f.id === DEFAULT_FEED_ID && !f.deleted)) {
    const i = feeds.findIndex((f) => f.id === DEFAULT_FEED_ID);
    if (i >= 0) feeds.splice(i, 1);
    feeds.unshift(base.feeds[0]);
  }

  const activeId = isObj(raw.active) && typeof raw.active.feed_id === 'string' ? raw.active.feed_id : DEFAULT_FEED_ID;
  const activeOk = feeds.some((f) => f.id === activeId && !f.deleted);
  const settings = isObj(raw.settings) ? raw.settings : {};

  return {
    version: SCHEMA_VERSION,
    saved,
    dismissed: sanitizeMarks(raw.dismissed),
    seen: sanitizeMarks(raw.seen),
    feeds,
    active: {
      feed_id: activeOk ? activeId : DEFAULT_FEED_ID,
      updated_at: isObj(raw.active) && validTs(raw.active.updated_at) ? raw.active.updated_at : t,
    },
    settings: { hide_seen: typeof settings.hide_seen === 'boolean' ? settings.hide_seen : true, updated_at: validTs(settings.updated_at) ? settings.updated_at : t },
    seen_reset_at: validTs(raw.seen_reset_at) ? raw.seen_reset_at : null,
  };
}

const olderThan = (ts: string, cutoff: number): boolean => Date.parse(ts) < cutoff;

/** Drop seen/dismissed records older than PRUNE_DAYS and tombstones older than that. Saved papers never expire. */
export function pruneUserData(d: UserData, now: Date, days = PRUNE_DAYS): UserData {
  const cutoff = now.getTime() - days * 86_400_000;
  const keepMarks = (m: Record<string, MarkRecord>) => {
    const out: Record<string, MarkRecord> = {};
    for (const [k, v] of Object.entries(m)) if (!olderThan(v.ts, cutoff) && !(v.deleted && olderThan(v.updated_at, cutoff))) out[k] = v;
    return out;
  };
  const saved: Record<string, SavedRecord> = {};
  for (const [k, v] of Object.entries(d.saved)) if (!(v.deleted && olderThan(v.updated_at, cutoff))) saved[k] = v;
  return {
    ...d,
    saved,
    dismissed: keepMarks(d.dismissed),
    seen: keepMarks(d.seen),
    feeds: d.feeds.filter((f) => !(f.deleted && olderThan(f.updated_at, cutoff))),
  };
}

// ---- selectors -------------------------------------------------------------

export const isSaved = (d: UserData, doi: string): boolean => !!d.saved[doi] && !d.saved[doi].deleted;

/** Saved papers, most recently saved first. */
export function savedList(d: UserData): SavedRecord[] {
  return Object.values(d.saved)
    .filter((r) => !r.deleted)
    .sort((a, b) => Date.parse(b.saved_at) - Date.parse(a.saved_at));
}

export const liveFeeds = (d: UserData): FeedRecord[] => d.feeds.filter((f) => !f.deleted);
export const activeFeed = (d: UserData): FeedRecord => liveFeeds(d).find((f) => f.id === d.active.feed_id) ?? liveFeeds(d)[0];
export const seenCount = (d: UserData): number => Object.values(d.seen).filter((r) => !r.deleted).length;

/**
 * DOIs to leave out when a feed is (re)built: dismissed always, seen only when `hide_seen`.
 * Callers take this snapshot at build time and never re-apply it while the user scrolls.
 */
export function hiddenDois(d: UserData, hideSeen: boolean = d.settings.hide_seen): Set<string> {
  const out = new Set<string>();
  for (const [doi, r] of Object.entries(d.dismissed)) if (!r.deleted) out.add(doi);
  if (hideSeen) for (const [doi, r] of Object.entries(d.seen)) if (!r.deleted) out.add(doi);
  return out;
}

// ---- mutations (pure) ------------------------------------------------------

/** `savedAt` restores the original position when undoing a removal. */
export function savePaper(d: UserData, paper: Paper, now: Date, savedAt?: string): UserData {
  if (isSaved(d, paper.doi)) return d; // saving twice keeps the original saved_at
  const t = iso(now);
  return { ...d, saved: { ...d.saved, [paper.doi]: { paper, saved_at: savedAt && validTs(savedAt) ? savedAt : t, updated_at: t } } };
}

export function unsavePaper(d: UserData, doi: string, now: Date): UserData {
  const r = d.saved[doi];
  if (!r || r.deleted) return d;
  return { ...d, saved: { ...d.saved, [doi]: { ...r, deleted: true, updated_at: iso(now) } } };
}

export function dismissPaper(d: UserData, doi: string, now: Date): UserData {
  const t = iso(now);
  return { ...d, dismissed: { ...d.dismissed, [doi]: { ts: t, updated_at: t } } };
}

export function undismissPaper(d: UserData, doi: string, now: Date): UserData {
  const r = d.dismissed[doi];
  if (!r || r.deleted) return d;
  return { ...d, dismissed: { ...d.dismissed, [doi]: { ...r, deleted: true, updated_at: iso(now) } } };
}

/** Records `doi` as seen. Mutates `d.seen` in place (hot path, nobody re-renders for it). */
export function markSeen(d: UserData, doi: string, now: Date): boolean {
  const r = d.seen[doi];
  if (r && !r.deleted) return false;
  const t = iso(now);
  d.seen[doi] = { ts: t, updated_at: t };
  return true;
}

export function resetSeen(d: UserData, now: Date): UserData {
  return { ...d, seen: {}, seen_reset_at: iso(now) };
}

export function setHideSeen(d: UserData, hide: boolean, now: Date): UserData {
  return { ...d, settings: { hide_seen: hide, updated_at: iso(now) } };
}

export function setActiveFeed(d: UserData, id: string, now: Date): UserData {
  if (!liveFeeds(d).some((f) => f.id === id) || d.active.feed_id === id) return d;
  return { ...d, active: { feed_id: id, updated_at: iso(now) } };
}

export function newFeedId(now: Date): string {
  return `f${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function cleanFeedName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, 40);
}

/** Create a feed and make it active. Returns the new id. */
export function createFeed(d: UserData, name: string, filters: Filters, now: Date, id = newFeedId(now)): { data: UserData; id: string } {
  const t = iso(now);
  const rec: FeedRecord = { id, name: cleanFeedName(name) || 'Untitled feed', filters: normalizeFilters(filters), updated_at: t };
  return { data: { ...d, feeds: [...d.feeds, rec], active: { feed_id: id, updated_at: t } }, id };
}

export function updateFeed(d: UserData, id: string, patch: { name?: string; filters?: Filters }, now: Date): UserData {
  const t = iso(now);
  return {
    ...d,
    feeds: d.feeds.map((f) => {
      if (f.id !== id || f.deleted) return f;
      const name = patch.name !== undefined && id !== DEFAULT_FEED_ID ? cleanFeedName(patch.name) || f.name : f.name;
      return { ...f, name, filters: patch.filters ? normalizeFilters(patch.filters) : f.filters, updated_at: t };
    }),
  };
}

export function deleteFeed(d: UserData, id: string, now: Date): UserData {
  if (id === DEFAULT_FEED_ID) return d;
  const t = iso(now);
  const feeds = d.feeds.map((f) => (f.id === id && !f.deleted ? { ...f, deleted: true, updated_at: t } : f));
  return { ...d, feeds, active: d.active.feed_id === id ? { feed_id: DEFAULT_FEED_ID, updated_at: t } : d.active };
}

export function duplicateFeed(d: UserData, id: string, now: Date): { data: UserData; id: string | null } {
  const src = liveFeeds(d).find((f) => f.id === id);
  if (!src) return { data: d, id: null };
  return createFeed(d, `${src.name} copy`, src.filters, now);
}

// ---- store -----------------------------------------------------------------

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): KV | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // blocked (private mode, sandboxed iframe)
  }
}

export function loadUserData(s: KV | null, now: Date): UserData {
  let raw: unknown = null;
  let legacy: unknown;
  try {
    const txt = s?.getItem(USERDATA_KEY);
    if (txt) raw = JSON.parse(txt);
    else {
      const old = s?.getItem(LEGACY_FILTERS_KEY);
      if (old) legacy = JSON.parse(old);
    }
  } catch {
    raw = null;
  }
  return pruneUserData(migrateUserData(raw, now, legacy), now);
}

export interface UserStore {
  getState(): UserData;
  subscribe(fn: () => void): () => void;
  /** Fires on every local change, including the quiet seen marks (which never re-render). Used by sync. */
  onDirty(fn: () => void): () => void;
  /** Phase 3 hook: replace everything (e.g. with a merged server copy). */
  replace(next: UserData): void;
  save(paper: Paper, savedAt?: string): void;
  unsave(doi: string): void;
  dismiss(doi: string): void;
  undismiss(doi: string): void;
  /** Quiet (no re-render); persisted lazily. */
  markSeen(doi: string): void;
  resetSeen(): void;
  setHideSeen(hide: boolean): void;
  setActiveFeed(id: string): void;
  createFeed(name: string, filters: Filters): string;
  updateFeed(id: string, patch: { name?: string; filters?: Filters }): void;
  deleteFeed(id: string): void;
  duplicateFeed(id: string): string | null;
  /** Write pending changes now. */
  flush(): void;
}

export function createUserStore(storage: KV | null = defaultStorage(), clock: () => Date = () => new Date(), debounceMs = 400): UserStore {
  let state = loadUserData(storage, clock());
  const listeners = new Set<() => void>();
  const dirtyListeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;

  const write = () => {
    timer = null;
    if (!dirty) return;
    dirty = false;
    try {
      storage?.setItem(USERDATA_KEY, JSON.stringify(state));
      storage?.removeItem(LEGACY_FILTERS_KEY);
    } catch {
      /* quota / blocked: state still works for this session */
    }
  };
  const schedule = () => {
    dirty = true;
    dirtyListeners.forEach((l) => l());
    if (timer === null) timer = setTimeout(write, debounceMs);
  };
  const commit = (next: UserData) => {
    if (next === state) return;
    state = next;
    schedule();
    listeners.forEach((l) => l());
  };

  if (typeof window !== 'undefined') {
    const flushNow = () => {
      if (timer !== null) clearTimeout(timer);
      write();
    };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushNow());
  }

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onDirty(fn) {
      dirtyListeners.add(fn);
      return () => dirtyListeners.delete(fn);
    },
    replace: (next) => commit(pruneUserData(migrateUserData(next, clock()), clock())),
    save: (p, savedAt) => commit(savePaper(state, p, clock(), savedAt)),
    unsave: (doi) => commit(unsavePaper(state, doi, clock())),
    dismiss: (doi) => commit(dismissPaper(state, doi, clock())),
    undismiss: (doi) => commit(undismissPaper(state, doi, clock())),
    markSeen(doi) {
      if (markSeen(state, doi, clock())) schedule();
    },
    resetSeen: () => commit(resetSeen(state, clock())),
    setHideSeen: (h) => commit(setHideSeen(state, h, clock())),
    setActiveFeed: (id) => commit(setActiveFeed(state, id, clock())),
    createFeed(name, filters) {
      const r = createFeed(state, name, filters, clock());
      commit(r.data);
      return r.id;
    },
    updateFeed: (id, patch) => commit(updateFeed(state, id, patch, clock())),
    deleteFeed: (id) => commit(deleteFeed(state, id, clock())),
    duplicateFeed(id) {
      const r = duplicateFeed(state, id, clock());
      commit(r.data);
      return r.id;
    },
    flush() {
      if (timer !== null) clearTimeout(timer);
      write();
    },
  };
}

let singleton: UserStore | null = null;
export function userStore(): UserStore {
  return (singleton ??= createUserStore());
}
