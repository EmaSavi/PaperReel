/**
 * Sync engine (docs/api.md, "Sync").
 *
 * Pure part: userdata ⇄ API record mapping, push selection, last-writer-wins merge.
 * Runtime part: `runSync` (one push+pull round, loops on has_more) and `createSyncController`
 * (triggers, debounce, backoff, 401 handling).
 *
 * Merge rules (per record, `updated_at` strictly newer wins, ties keep the local one):
 *   saved / dismissed / feeds   LWW, tombstones (`deleted`) travel like any record
 *   seen                        LWW; a remote delete only removes a local seen mark that is older
 *   active, settings            LWW
 *   meta/seen_reset_at          max(local, remote); every seen mark with ts < reset is dropped
 * Remote changes are merged into the *current* store state at response time, so edits made while a
 * request was in flight are never lost, and nothing is merged when nothing changed.
 */
import { useSyncExternalStore } from 'react';
import { ApiError, apiClient, type ApiClient, type ApiRecord } from './api';
import { accountStore, SYNC_KEY_PREFIX, type AccountStore } from './account';
import { DEFAULT_FEED_ID, emptyUserData, userStore, type FeedRecord, type MarkRecord, type SavedRecord, type UserData, type UserStore } from './userdata';
import type { Filters } from './filters';
import type { Paper } from './types';

export const BATCH_SIZE = 2000;
export const DEBOUNCE_MS = 3000;
export const INTERVAL_MS = 5 * 60_000;
const MAX_PULL_ROUNDS = 200;

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const ts = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);
const validTs = (v: unknown): v is string => !Number.isNaN(ts(v));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// ---- local → API ------------------------------------------------------------

export function toApiRecords(d: UserData): ApiRecord[] {
  const out: ApiRecord[] = [];
  for (const [doi, r] of Object.entries(d.saved)) out.push({ kind: 'saved', key: doi, data: { paper: r.paper, saved_at: r.saved_at }, updated_at: r.updated_at, deleted: !!r.deleted });
  for (const [doi, r] of Object.entries(d.dismissed)) out.push({ kind: 'dismissed', key: doi, data: { ts: r.ts }, updated_at: r.updated_at, deleted: !!r.deleted });
  for (const [doi, r] of Object.entries(d.seen)) out.push({ kind: 'seen', key: doi, data: { ts: r.ts }, updated_at: r.updated_at, deleted: !!r.deleted });
  for (const f of d.feeds) out.push({ kind: 'feed', key: f.id, data: { name: f.name, filters: f.filters }, updated_at: f.updated_at, deleted: !!f.deleted });
  out.push({ kind: 'active', key: 'active', data: { feed_id: d.active.feed_id }, updated_at: d.active.updated_at, deleted: false });
  out.push({ kind: 'settings', key: 'settings', data: { hide_seen: d.settings.hide_seen }, updated_at: d.settings.updated_at, deleted: false });
  if (d.seen_reset_at) out.push({ kind: 'meta', key: 'seen_reset_at', data: { at: d.seen_reset_at }, updated_at: d.seen_reset_at, deleted: false });
  return out;
}

/** Records changed after `lastPushedAt` (all of them when null), oldest first. */
export function pendingChanges(d: UserData, lastPushedAt: string | null): ApiRecord[] {
  const since = lastPushedAt && validTs(lastPushedAt) ? ts(lastPushedAt) : -Infinity;
  return toApiRecords(d)
    .filter((r) => validTs(r.updated_at) && ts(r.updated_at) > since)
    .sort((a, b) => ts(a.updated_at) - ts(b.updated_at));
}

// ---- API → local (LWW) ------------------------------------------------------

const newer = (incoming: string, current: string | undefined): boolean => current === undefined || ts(incoming) > ts(current);

/** Merge pulled records into `d`. Returns `d` itself when nothing changed. */
export function applyRemote(d: UserData, records: readonly ApiRecord[]): UserData {
  let changed = false;
  const saved = { ...d.saved };
  const dismissed = { ...d.dismissed };
  const seen = { ...d.seen };
  let feeds = d.feeds;
  let active = d.active;
  let settings = d.settings;
  let reset = d.seen_reset_at;

  for (const r of records) {
    if (!r || typeof r.key !== 'string' || !validTs(r.updated_at)) continue;
    const data = isObj(r.data) ? r.data : {};
    const deleted = r.deleted === true;
    switch (r.kind) {
      case 'saved': {
        const cur = saved[r.key];
        if (!newer(r.updated_at, cur?.updated_at)) break;
        if (deleted) {
          if (cur && !cur.deleted) {
            saved[r.key] = { ...cur, deleted: true, updated_at: r.updated_at };
            changed = true;
          } else if (cur) {
            saved[r.key] = { ...cur, updated_at: r.updated_at };
            changed = true;
          }
          break;
        }
        if (!isObj(data.paper) || typeof data.paper.doi !== 'string') break;
        const rec: SavedRecord = { paper: data.paper as unknown as Paper, saved_at: validTs(data.saved_at) ? data.saved_at : r.updated_at, updated_at: r.updated_at };
        saved[r.key] = rec;
        changed = true;
        break;
      }
      case 'dismissed':
      case 'seen': {
        const map = r.kind === 'seen' ? seen : dismissed;
        const cur = map[r.key];
        if (!newer(r.updated_at, cur?.updated_at)) break;
        if (deleted) {
          if (!cur) break;
          if (r.kind === 'seen') delete map[r.key]; // seen has no tombstones: plain delete
          else map[r.key] = { ...cur, deleted: true, updated_at: r.updated_at };
          changed = true;
          break;
        }
        if (!validTs(data.ts)) break;
        const rec: MarkRecord = { ts: data.ts, updated_at: r.updated_at };
        map[r.key] = rec;
        changed = true;
        break;
      }
      case 'feed': {
        const i = feeds.findIndex((f) => f.id === r.key);
        const cur = i >= 0 ? feeds[i] : undefined;
        if (!newer(r.updated_at, cur?.updated_at)) break;
        if (deleted) {
          if (!cur || r.key === DEFAULT_FEED_ID) break;
          feeds = feeds.map((f, j) => (j === i ? { ...f, deleted: true, updated_at: r.updated_at } : f));
          changed = true;
          break;
        }
        if (typeof data.name !== 'string' || !isObj(data.filters)) break;
        const rec: FeedRecord = { id: r.key, name: data.name, filters: data.filters as unknown as Filters, updated_at: r.updated_at };
        feeds = i >= 0 ? feeds.map((f, j) => (j === i ? rec : f)) : [...feeds, rec];
        changed = true;
        break;
      }
      case 'active':
        if (!deleted && typeof data.feed_id === 'string' && newer(r.updated_at, active.updated_at)) {
          active = { feed_id: data.feed_id, updated_at: r.updated_at };
          changed = true;
        }
        break;
      case 'settings':
        if (!deleted && typeof data.hide_seen === 'boolean' && newer(r.updated_at, settings.updated_at)) {
          settings = { hide_seen: data.hide_seen, updated_at: r.updated_at };
          changed = true;
        }
        break;
      case 'meta':
        if (r.key === 'seen_reset_at' && !deleted && validTs(data.at) && (reset === null || ts(data.at) > ts(reset))) {
          reset = data.at;
          changed = true;
        }
        break;
    }
  }

  // seen_reset_at: every seen mark older than the reset is gone (both directions).
  if (reset !== null) {
    const cut = ts(reset);
    for (const [doi, m] of Object.entries(seen)) {
      if (ts(m.ts) < cut) {
        delete seen[doi];
        changed = true;
      }
    }
  }

  return changed ? { ...d, saved, dismissed, seen, feeds, active, settings, seen_reset_at: reset } : d;
}

// ---- per-account sync state --------------------------------------------------

export interface SyncState {
  cursor: number;
  /** ISO `updated_at` of the newest record already pushed (null = nothing pushed yet). */
  last_pushed_at: string | null;
  last_sync_at: string | null;
}
export const emptySyncState = (): SyncState => ({ cursor: 0, last_pushed_at: null, last_sync_at: null });
export const syncKey = (userId: string | number): string => `${SYNC_KEY_PREFIX}${userId}`;

export function loadSyncState(s: KV | null, userId: string | number): SyncState {
  try {
    const r = JSON.parse(s?.getItem(syncKey(userId)) ?? 'null') as Partial<SyncState> | null;
    if (r && typeof r.cursor === 'number' && r.cursor >= 0) {
      return { cursor: r.cursor, last_pushed_at: validTs(r.last_pushed_at) ? r.last_pushed_at : null, last_sync_at: validTs(r.last_sync_at) ? r.last_sync_at : null };
    }
  } catch {
    /* fall through */
  }
  return emptySyncState();
}
export function saveSyncState(s: KV | null, userId: string | number, st: SyncState): void {
  try {
    s?.setItem(syncKey(userId), JSON.stringify(st));
  } catch {
    /* quota / blocked */
  }
}

// ---- one sync round ----------------------------------------------------------

export interface RunDeps {
  api: Pick<ApiClient, 'sync'>;
  token: string;
  /** Current store; merged results are applied to whatever state it holds when a response arrives. */
  getState: () => UserData;
  apply: (next: UserData) => void;
  state: SyncState;
  persist: (st: SyncState) => void;
  now?: () => Date;
  batchSize?: number;
}
export interface RunResult {
  state: SyncState;
  pushed: number;
  pulled: number;
}

/** Push every record newer than `last_pushed_at` (batches), pull everything after `cursor` (loops on has_more). */
export async function runSync(deps: RunDeps): Promise<RunResult> {
  const { api, token, getState, apply, persist } = deps;
  const size = deps.batchSize ?? BATCH_SIZE;
  let st = { ...deps.state };
  const pending = pendingChanges(getState(), st.last_pushed_at);
  const plan: ApiRecord[][] = [];
  for (let i = 0; i < pending.length; i += size) plan.push(pending.slice(i, i + size));
  if (!plan.length) plan.push([]);

  let pulled = 0;
  let more = false;
  const round = async (changes: ApiRecord[]) => {
    const resp = await api.sync(token, st.cursor, changes);
    const advanced = resp.cursor > st.cursor;
    if (changes.length) {
      const top = changes[changes.length - 1].updated_at; // ascending order
      if (!st.last_pushed_at || ts(top) > ts(st.last_pushed_at)) st = { ...st, last_pushed_at: top };
    }
    const cur = getState();
    const next = applyRemote(cur, resp.changes);
    if (next !== cur) apply(next);
    pulled += resp.changes.length;
    st = { ...st, cursor: Math.max(st.cursor, resp.cursor) };
    persist(st);
    more = resp.has_more && (advanced || changes.length > 0);
  };

  for (const batch of plan) await round(batch);
  for (let i = 0; more && i < MAX_PULL_ROUNDS; i++) await round([]);

  st = { ...st, last_sync_at: (deps.now?.() ?? new Date()).toISOString() };
  persist(st);
  return { state: st, pushed: pending.length, pulled };
}

// ---- backoff -----------------------------------------------------------------

/** 30 s, 1 min, 2 min … capped at 15 min, ±20 % jitter. `failures` ≥ 1. */
export function backoffMs(failures: number, rand: () => number = Math.random): number {
  const base = Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, failures - 1));
  return Math.round(base * (0.8 + rand() * 0.4));
}

// ---- controller -----------------------------------------------------------------

export type SyncPhase = 'idle' | 'syncing' | 'ok' | 'offline' | 'error';
export interface SyncStatus {
  phase: SyncPhase;
  lastSyncAt: string | null;
  error: string | null;
}

export interface Controller {
  getStatus(): SyncStatus;
  subscribe(fn: () => void): () => void;
  syncNow(): Promise<void>;
  /** Called after local changes: syncs 3 s later (once). */
  schedule(): void;
  /** Hook up app-start / visibility / online / dirty / 5-minute triggers. Returns a detach function. */
  attach(): () => void;
  /** Forget the stored cursor for this account (after "clear local data"). */
  forget(userId: string | number): void;
}

export interface ControllerDeps {
  store: Pick<UserStore, 'getState' | 'replace' | 'onDirty'>;
  accounts: AccountStore;
  api: Pick<ApiClient, 'sync'>;
  storage?: KV | null;
  clock?: () => Date;
  debounceMs?: number;
}

function defaultStorage(): KV | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function createSyncController(deps: ControllerDeps): Controller {
  const { store, accounts, api } = deps;
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  const clock = deps.clock ?? (() => new Date());
  const debounceMs = deps.debounceMs ?? DEBOUNCE_MS;

  let status: SyncStatus = { phase: 'idle', lastSyncAt: null, error: null };
  const listeners = new Set<() => void>();
  const setStatus = (s: Partial<SyncStatus>) => {
    status = { ...status, ...s };
    listeners.forEach((l) => l());
  };

  let running: Promise<void> | null = null;
  let rerun = false;
  let applying = false;
  let failures = 0;
  let nextAllowed = 0; // backoff gate for automatic triggers
  let debounce: ReturnType<typeof setTimeout> | null = null;

  const loadStatus = () => {
    const a = accounts.getState().account;
    setStatus({ lastSyncAt: a ? loadSyncState(storage, a.user.id).last_sync_at : null, phase: 'idle', error: null });
  };

  async function once(): Promise<void> {
    const account = accounts.getState().account;
    if (!account) return; // never sync when signed out
    setStatus({ phase: 'syncing', error: null });
    try {
      const res = await runSync({
        api,
        token: account.token,
        getState: store.getState,
        apply: (next) => {
          applying = true;
          try {
            store.replace(next);
          } finally {
            applying = false;
          }
        },
        state: loadSyncState(storage, account.user.id),
        persist: (st) => saveSyncState(storage, account.user.id, st),
        now: clock,
      });
      failures = 0;
      nextAllowed = 0;
      setStatus({ phase: 'ok', lastSyncAt: res.state.last_sync_at, error: null });
    } catch (e) {
      if (accounts.getState().account?.token !== account.token) return; // signed out / switched meanwhile
      if (e instanceof ApiError && e.kind === 'unauthorized') {
        accounts.signOut('Your sign-in was revoked, so syncing stopped. Your papers are still here. Log in again to keep syncing.');
        setStatus({ phase: 'idle', error: null, lastSyncAt: null });
        return;
      }
      failures += 1;
      nextAllowed = clock().getTime() + backoffMs(failures);
      const offline = e instanceof ApiError && e.kind === 'network';
      setStatus({ phase: offline ? 'offline' : 'error', error: offline ? 'Offline' : 'Sync failed' });
    }
  }

  function syncNow(): Promise<void> {
    if (running) {
      rerun = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          rerun = false;
          await once();
        } while (rerun && accounts.getState().account);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  /** Automatic triggers respect the backoff window. */
  const auto = () => {
    if (!accounts.getState().account) return;
    const wait = nextAllowed - clock().getTime();
    if (wait > 0) {
      schedule(wait);
      return;
    }
    void syncNow();
  };
  function schedule(ms: number = debounceMs) {
    if (!accounts.getState().account) return;
    if (debounce !== null) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      auto();
    }, Math.max(ms, debounceMs));
  }

  return {
    getStatus: () => status,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    syncNow,
    schedule: () => schedule(),
    forget(userId) {
      try {
        storage?.removeItem(syncKey(userId));
      } catch {
        /* ignore */
      }
    },
    attach() {
      const offs: (() => void)[] = [];
      loadStatus();
      offs.push(
        store.onDirty(() => {
          if (!applying) schedule();
        }),
      );
      let lastId: string | number | null = accounts.getState().account?.user.id ?? null;
      offs.push(
        accounts.subscribe(() => {
          const a = accounts.getState().account;
          const id = a?.user.id ?? null;
          if (id === lastId) return;
          lastId = id;
          failures = 0;
          nextAllowed = 0;
          if (debounce !== null) clearTimeout(debounce);
          debounce = null;
          loadStatus();
          if (a) void syncNow(); // signed in: first sync merges both ways
        }),
      );
      if (typeof document !== 'undefined' && typeof window !== 'undefined') {
        const onVis = () => document.visibilityState === 'visible' && auto();
        document.addEventListener('visibilitychange', onVis);
        window.addEventListener('online', auto);
        offs.push(() => {
          document.removeEventListener('visibilitychange', onVis);
          window.removeEventListener('online', auto);
        });
        const iv = setInterval(() => document.visibilityState === 'visible' && auto(), INTERVAL_MS);
        offs.push(() => clearInterval(iv));
      }
      auto(); // app start
      return () => {
        offs.forEach((f) => f());
        if (debounce !== null) clearTimeout(debounce);
      };
    },
  };
}

// ---- singletons / hooks ---------------------------------------------------------

let ctl: Controller | null = null;
export const syncController = (): Controller => (ctl ??= createSyncController({ store: userStore(), accounts: accountStore(), api: apiClient }));

export function useSyncStatus(): SyncStatus {
  const c = syncController();
  return useSyncExternalStore(c.subscribe, c.getStatus);
}

/** Wipe local user data (used by "Log out and clear this device"). */
export function clearLocalData(store: Pick<UserStore, 'replace'> = userStore(), now: Date = new Date()): void {
  store.replace(emptyUserData(now));
}
