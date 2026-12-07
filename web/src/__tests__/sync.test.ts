import { describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiRecord, type SyncResponse } from '../api';
import { createAccountStore } from '../account';
import { DEFAULT_FILTERS } from '../filters';
import { applyRemote, backoffMs, createSyncController, emptySyncState, loadSyncState, pendingChanges, runSync, saveSyncState, syncKey, toApiRecords, type SyncState } from '../sync';
import { createUserStore, dismissPaper, emptyUserData, markSeen, resetSeen, savePaper, unsavePaper, updateFeed, createFeed } from '../userdata';
import { paper } from './helpers';

const at = (s: string) => new Date(`2026-12-07T${s}Z`);
const T = (s: string) => `2026-12-07T${s}.000Z`;
const rec = (kind: string, key: string, data: Record<string, unknown>, updated_at: string, deleted = false): ApiRecord => ({ kind, key, data, updated_at, deleted });
const base = () => emptyUserData(at('09:00:00'));
const P = paper({ doi: '10.1021/a', title: 'A' });
const Q = paper({ doi: '10.1021/b', title: 'B' });

describe('mapping local → API', () => {
  it('emits every kind with the contract shapes', () => {
    let d = base();
    d = savePaper(d, P, at('10:00:00'));
    d = unsavePaper(savePaper(d, Q, at('10:01:00')), Q.doi, at('10:02:00'));
    d = dismissPaper(d, 'd1', at('10:03:00'));
    markSeen(d, 's1', at('10:04:00'));
    d = createFeed(d, 'Org', { ...DEFAULT_FILTERS, include: ['x'] }, at('10:05:00'), 'f1').data;
    d = resetSeen(d, at('10:06:00'));
    const byKey = Object.fromEntries(toApiRecords(d).map((r) => [`${r.kind}/${r.key}`, r]));
    expect(byKey['saved/10.1021/a']).toEqual({ kind: 'saved', key: '10.1021/a', data: { paper: P, saved_at: T('10:00:00') }, updated_at: T('10:00:00'), deleted: false });
    expect(byKey['saved/10.1021/b'].deleted).toBe(true);
    expect(byKey['dismissed/d1']).toMatchObject({ data: { ts: T('10:03:00') }, deleted: false });
    expect(byKey['seen/s1']).toBeUndefined(); // reset wiped it
    expect(byKey['feed/f1'].data).toMatchObject({ name: 'Org' });
    expect(byKey['feed/all']).toBeDefined();
    expect(byKey['active/active'].data).toEqual({ feed_id: 'f1' });
    expect(byKey['settings/settings'].data).toEqual({ hide_seen: true });
    expect(byKey['meta/seen_reset_at']).toEqual({ kind: 'meta', key: 'seen_reset_at', data: { at: T('10:06:00') }, updated_at: T('10:06:00'), deleted: false });
  });
  it('seen marks map to {ts}', () => {
    const d = base();
    markSeen(d, 's1', at('10:04:00'));
    expect(toApiRecords(d).find((r) => r.kind === 'seen')).toEqual({ kind: 'seen', key: 's1', data: { ts: T('10:04:00') }, updated_at: T('10:04:00'), deleted: false });
  });
});

describe('push selection', () => {
  it('sends only records newer than last_pushed_at, oldest first', () => {
    let d = base();
    d = savePaper(d, P, at('10:00:00'));
    d = savePaper(d, Q, at('11:00:00'));
    d = dismissPaper(d, 'x', at('10:30:00'));
    expect(pendingChanges(d, T('10:15:00')).map((r) => r.key)).toEqual(['x', '10.1021/b']);
    expect(pendingChanges(d, T('11:00:00'))).toEqual([]); // strictly newer
    const all = pendingChanges(d, null);
    expect(all.length).toBeGreaterThanOrEqual(6);
    const times = all.map((r) => Date.parse(r.updated_at));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });
});

describe('LWW merge', () => {
  it('newer remote wins, older loses, tie keeps local', () => {
    const d = savePaper(base(), P, at('10:00:00'));
    const remote = (u: string, title: string) => rec('saved', P.doi, { paper: { ...P, title }, saved_at: T('10:00:00') }, T(u));
    expect(applyRemote(d, [remote('10:00:01', 'new')]).saved[P.doi].paper.title).toBe('new');
    expect(applyRemote(d, [remote('09:59:59', 'old')])).toBe(d);
    expect(applyRemote(d, [remote('10:00:00', 'tie')])).toBe(d);
  });
  it('tombstones: a newer remote delete removes, an older one does not, a newer local delete survives', () => {
    const d = savePaper(base(), P, at('10:00:00'));
    const del = (u: string) => rec('saved', P.doi, {}, T(u), true);
    const gone = applyRemote(d, [del('10:05:00')]);
    expect(gone.saved[P.doi]).toMatchObject({ deleted: true, updated_at: T('10:05:00') });
    expect(gone.saved[P.doi].paper.title).toBe('A'); // snapshot kept locally
    expect(applyRemote(d, [del('09:00:00')])).toBe(d);
    const localDeleted = unsavePaper(d, P.doi, at('10:10:00'));
    const revived = rec('saved', P.doi, { paper: P, saved_at: T('10:00:00') }, T('10:05:00'));
    expect(applyRemote(localDeleted, [revived])).toBe(localDeleted);
  });
  it('a remote delete of an unknown saved paper is ignored; a remote save of a new one is added', () => {
    expect(applyRemote(base(), [rec('saved', 'zzz', {}, T('10:00:00'), true)])).toEqual(base());
    expect(applyRemote(base(), [rec('saved', Q.doi, { paper: Q, saved_at: T('09:30:00') }, T('10:00:00'))]).saved[Q.doi].saved_at).toBe(T('09:30:00'));
  });
  it('dismissed: delete becomes a tombstone', () => {
    const d = dismissPaper(base(), 'x', at('10:00:00'));
    const n = applyRemote(d, [rec('dismissed', 'x', { ts: T('10:00:00') }, T('10:01:00'), true)]);
    expect(n.dismissed.x.deleted).toBe(true);
  });
  it('seen: remote mark added; remote delete only beats an older local mark', () => {
    const d = base();
    markSeen(d, 'a', at('10:00:00'));
    const added = applyRemote(d, [rec('seen', 'b', { ts: T('10:01:00') }, T('10:01:00'))]);
    expect(Object.keys(added.seen).sort()).toEqual(['a', 'b']);
    expect(applyRemote(d, [rec('seen', 'a', { ts: T('10:00:00') }, T('10:02:00'), true)]).seen.a).toBeUndefined();
    expect(applyRemote(d, [rec('seen', 'a', { ts: T('10:00:00') }, T('09:00:00'), true)])).toBe(d);
  });
  it('feeds, active and settings are LWW; "all" can never be deleted', () => {
    let d = createFeed(base(), 'Mine', DEFAULT_FILTERS, at('10:00:00'), 'f1').data;
    d = applyRemote(d, [
      rec('feed', 'f1', { name: 'Renamed', filters: { ...DEFAULT_FILTERS, include: ['k'] } }, T('10:30:00')),
      rec('feed', 'all', {}, T('11:00:00'), true),
      rec('feed', 'f2', { name: 'Other', filters: DEFAULT_FILTERS }, T('10:31:00')),
      rec('active', 'active', { feed_id: 'f2' }, T('10:32:00')),
      rec('settings', 'settings', { hide_seen: false }, T('10:33:00')),
    ]);
    expect(d.feeds.find((f) => f.id === 'f1')?.name).toBe('Renamed');
    expect(d.feeds.find((f) => f.id === 'all')?.deleted).toBeUndefined();
    expect(d.feeds.some((f) => f.id === 'f2')).toBe(true);
    expect(d.active.feed_id).toBe('f2');
    expect(d.settings.hide_seen).toBe(false);
    // older ones lose
    const same = applyRemote(d, [rec('settings', 'settings', { hide_seen: true }, T('08:00:00')), rec('active', 'active', { feed_id: 'f1' }, T('08:00:00'))]);
    expect(same).toBe(d);
    const stale = updateFeed(d, 'f1', { name: 'Local newer' }, at('12:00:00'));
    expect(applyRemote(stale, [rec('feed', 'f1', { name: 'x', filters: DEFAULT_FILTERS }, T('10:00:00'))])).toBe(stale);
  });
  it('seen_reset_at: takes the later one and drops older seen marks', () => {
    const d = base();
    markSeen(d, 'old', at('10:00:00'));
    markSeen(d, 'new', at('12:00:00'));
    const n = applyRemote(d, [rec('meta', 'seen_reset_at', { at: T('11:00:00') }, T('11:00:00'))]);
    expect(n.seen_reset_at).toBe(T('11:00:00'));
    expect(Object.keys(n.seen)).toEqual(['new']);
    const again = applyRemote(n, [rec('meta', 'seen_reset_at', { at: T('10:30:00') }, T('10:30:00'))]);
    expect(again.seen_reset_at).toBe(T('11:00:00')); // older reset never moves it back
  });
  it('a seen mark pulled after a reset is dropped when older than the reset', () => {
    const d = resetSeen(base(), at('11:00:00'));
    const n = applyRemote(d, [rec('seen', 'z', { ts: T('10:00:00') }, T('10:00:00'))]);
    expect(n.seen.z).toBeUndefined();
  });
  it('ignores junk records', () => {
    const d = base();
    expect(applyRemote(d, [rec('saved', 'k', { paper: 5 }, 'not a date'), rec('weird', 'k', {}, T('10:00:00')), rec('saved', 'k', { paper: null }, T('10:00:00'))])).toBe(d);
  });
});

describe('first login merge (union)', () => {
  it('keeps local-only and remote-only records, LWW on conflicts, and pushes everything local', async () => {
    let local = savePaper(base(), P, at('10:00:00'));
    local = savePaper(local, Q, at('10:00:00'));
    const remoteRecs = [
      rec('saved', 'remote-only', { paper: paper({ doi: 'remote-only' }), saved_at: T('09:00:00') }, T('09:00:00')),
      rec('saved', Q.doi, { paper: { ...Q, title: 'B remote' }, saved_at: T('10:00:00') }, T('10:30:00')), // newer than local
      rec('saved', P.doi, { paper: { ...P, title: 'A remote' }, saved_at: T('10:00:00') }, T('09:00:00')), // older than local
    ];
    const sent: ApiRecord[][] = [];
    let cur = local;
    const out = await runSync({
      api: { sync: async (_t, _c, changes) => (sent.push(changes), { cursor: 3, changes: remoteRecs, has_more: false }) },
      token: 't',
      getState: () => cur,
      apply: (n) => (cur = n),
      state: emptySyncState(),
      persist: () => {},
    });
    expect(Object.keys(cur.saved).sort()).toEqual([P.doi, Q.doi, 'remote-only'].sort());
    expect(cur.saved[Q.doi].paper.title).toBe('B remote');
    expect(cur.saved[P.doi].paper.title).toBe('A');
    expect(sent[0].filter((r) => r.kind === 'saved').map((r) => r.key).sort()).toEqual([P.doi, Q.doi]); // nothing local is lost
    expect(out.state.last_pushed_at).not.toBeNull();
  });
});

const resp = (cursor: number, changes: ApiRecord[], has_more = false): SyncResponse => ({ cursor, changes, has_more });

describe('runSync loop', () => {
  it('pulls while has_more, advancing the cursor, and persists state', async () => {
    const pages = [resp(2000, [rec('seen', 'a', { ts: T('10:00:00') }, T('10:00:00'))], true), resp(4000, [rec('seen', 'b', { ts: T('10:00:01') }, T('10:00:01'))], true), resp(4100, [], false)];
    const cursors: number[] = [];
    const saved: SyncState[] = [];
    let cur = base();
    const r = await runSync({
      api: { sync: async (_t, c) => (cursors.push(c), pages.shift()!) },
      token: 't',
      getState: () => cur,
      apply: (n) => (cur = n),
      state: { cursor: 0, last_pushed_at: T('23:00:00'), last_sync_at: null },
      persist: (s) => saved.push(s),
      now: () => at('12:00:00'),
    });
    expect(cursors).toEqual([0, 2000, 4000]);
    expect(r.state.cursor).toBe(4100);
    expect(r.pulled).toBe(2);
    expect(Object.keys(cur.seen).sort()).toEqual(['a', 'b']);
    expect(saved.at(-1)?.last_sync_at).toBe(T('12:00:00'));
  });
  it('splits pushes into batches and records last_pushed_at as the newest pushed', async () => {
    let d = base();
    for (let i = 0; i < 5; i++) d = dismissPaper(d, `d${i}`, new Date(Date.parse(T('10:00:00')) + i * 1000));
    const sizes: number[] = [];
    const r = await runSync({
      api: { sync: async (_t, c, ch) => (sizes.push(ch.length), resp(c + 1, [])) },
      token: 't',
      getState: () => d,
      apply: () => {},
      state: { cursor: 0, last_pushed_at: T('09:30:00'), last_sync_at: null },
      persist: () => {},
      batchSize: 2,
    });
    // 5 dismissed + active/settings/feed were created at 09:00 (older than last_pushed_at)
    expect(sizes).toEqual([2, 2, 1]);
    expect(r.state.last_pushed_at).toBe(T('10:00:04'));
    expect(r.pushed).toBe(5);
  });
  it('does not loop forever when the server keeps saying has_more without progress', async () => {
    const f = vi.fn(async () => resp(5, [], true));
    await runSync({ api: { sync: f }, token: 't', getState: base, apply: () => {}, state: { cursor: 5, last_pushed_at: T('23:00:00'), last_sync_at: null }, persist: () => {} });
    expect(f.mock.calls.length).toBeLessThanOrEqual(2);
  });
  it('merges into the state current at response time (edits made mid-flight survive)', async () => {
    let cur = base();
    const r = await runSync({
      api: {
        sync: async () => {
          cur = dismissPaper(cur, 'mid-flight', at('10:00:00')); // user acts while the request is out
          return resp(1, [rec('seen', 's', { ts: T('10:00:00') }, T('10:00:00'))]);
        },
      },
      token: 't',
      getState: () => cur,
      apply: (n) => (cur = n),
      state: emptySyncState(),
      persist: () => {},
    });
    expect(r.pulled).toBe(1);
    expect(cur.dismissed['mid-flight']).toBeDefined();
    expect(cur.seen.s).toBeDefined();
  });
});

describe('sync state storage', () => {
  it('is per account', () => {
    const mem = new Map<string, string>();
    const kv = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    saveSyncState(kv, 1, { cursor: 5, last_pushed_at: T('10:00:00'), last_sync_at: null });
    expect(loadSyncState(kv, 1).cursor).toBe(5);
    expect(loadSyncState(kv, 2)).toEqual(emptySyncState());
    expect(syncKey(1)).not.toBe(syncKey(2));
  });
});

describe('backoff', () => {
  it('grows exponentially, is capped and jittered', () => {
    const mid = () => 0.5;
    expect([1, 2, 3].map((n) => backoffMs(n, mid))).toEqual([30_000, 60_000, 120_000]);
    expect(backoffMs(20, mid)).toBe(900_000);
    expect(backoffMs(1, () => 0)).toBe(24_000);
  });
});

describe('controller', () => {
  const memKV = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };
  const setup = (sync: (token: string, cursor: number, changes: ApiRecord[]) => Promise<SyncResponse>) => {
    const storage = memKV();
    const store = createUserStore(storage, () => at('10:00:00'), 10);
    const accounts = createAccountStore(storage);
    const c = createSyncController({ store, accounts, api: { sync }, storage, clock: () => at('12:00:00') });
    return { store, accounts, c };
  };

  it('never syncs when signed out', async () => {
    const sync = vi.fn(async () => resp(1, []));
    const { c } = setup(sync);
    await c.syncNow();
    expect(sync).not.toHaveBeenCalled();
  });
  it('syncs when signed in and reports the time', async () => {
    const sync = vi.fn(async () => resp(1, []));
    const { c, accounts } = setup(sync);
    accounts.signIn({ token: 'tok', user: { id: 7, name: 'M' }, device_name: 'x' });
    await c.syncNow();
    expect(sync).toHaveBeenCalledWith('tok', 0, expect.any(Array));
    expect(c.getStatus()).toMatchObject({ phase: 'ok', lastSyncAt: T('12:00:00') });
  });
  it('401 signs out with a message and keeps local data', async () => {
    const { c, accounts, store } = setup(async () => Promise.reject(new ApiError('unauthorized', 401, 'bad token')));
    accounts.signIn({ token: 'tok', user: { id: 7, name: 'M' }, device_name: 'x' });
    store.save(P);
    await c.syncNow();
    expect(accounts.getState().account).toBeNull();
    expect(accounts.getState().notice).toMatch(/revoked/i);
    expect(store.getState().saved[P.doi]).toBeDefined();
  });
  it('network failure → offline status; other failure → error; nothing thrown', async () => {
    const a = setup(async () => Promise.reject(new ApiError('network', undefined, 'x')));
    a.accounts.signIn({ token: 't', user: { id: 1, name: 'M' }, device_name: '' });
    await expect(a.c.syncNow()).resolves.toBeUndefined();
    expect(a.c.getStatus().phase).toBe('offline');
    const b = setup(async () => Promise.reject(new ApiError('server', 500, 'x')));
    b.accounts.signIn({ token: 't', user: { id: 1, name: 'M' }, device_name: '' });
    await b.c.syncNow();
    expect(b.c.getStatus().phase).toBe('error');
  });
  it('applies pulled records to the store (seen only quietly in the data, no card removal logic here)', async () => {
    const { c, accounts, store } = setup(async () => resp(1, [rec('saved', Q.doi, { paper: Q, saved_at: T('09:00:00') }, T('09:00:00')), rec('dismissed', 'zz', { ts: T('09:00:00') }, T('09:00:00'))]));
    accounts.signIn({ token: 't', user: { id: 1, name: 'M' }, device_name: '' });
    await c.syncNow();
    expect(store.getState().saved[Q.doi].paper.title).toBe('B');
    expect(store.getState().dismissed.zz).toBeDefined();
  });
  it('a second syncNow during a running sync queues exactly one re-run', async () => {
    let n = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { c, accounts } = setup(async () => {
      n++;
      if (n === 1) await gate;
      return resp(n, []);
    });
    accounts.signIn({ token: 't', user: { id: 1, name: 'M' }, device_name: '' });
    const p1 = c.syncNow();
    void c.syncNow();
    void c.syncNow();
    release();
    await p1;
    expect(n).toBe(2);
  });
});
