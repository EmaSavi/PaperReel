import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS } from '../filters';
import {
  DEFAULT_FEED_ID,
  LEGACY_FILTERS_KEY,
  USERDATA_KEY,
  createFeed,
  createUserStore,
  deleteFeed,
  dismissPaper,
  duplicateFeed,
  emptyUserData,
  hiddenDois,
  isSaved,
  liveFeeds,
  loadUserData,
  markSeen,
  migrateUserData,
  pruneUserData,
  resetSeen,
  savePaper,
  savedList,
  seenCount,
  setActiveFeed,
  undismissPaper,
  unsavePaper,
  updateFeed,
} from '../userdata';
import { paper } from './helpers';

const T0 = new Date('2026-12-07T12:00:00Z');
const at = (days: number) => new Date(T0.getTime() + days * 86_400_000);

describe('schema', () => {
  it('fresh data has the default feed, hide_seen on, version 1', () => {
    const d = emptyUserData(T0);
    expect(d.version).toBe(1);
    expect(d.feeds).toHaveLength(1);
    expect(d.feeds[0]).toMatchObject({ id: DEFAULT_FEED_ID, name: 'All' });
    expect(d.active.feed_id).toBe(DEFAULT_FEED_ID);
    expect(d.settings.hide_seen).toBe(true);
  });
  it('every record carries updated_at', () => {
    let d = emptyUserData(T0);
    d = savePaper(d, paper({ doi: 'a' }), T0);
    d = dismissPaper(d, 'b', T0);
    markSeen(d, 'c', T0);
    expect(d.saved.a.updated_at).toBe(T0.toISOString());
    expect(d.dismissed.b.updated_at).toBe(T0.toISOString());
    expect(d.seen.c.updated_at).toBe(T0.toISOString());
    expect(d.feeds[0].updated_at).toBe(T0.toISOString());
  });
});

describe('migration', () => {
  it('garbage in = fresh data out, never throws', () => {
    for (const bad of [null, undefined, 5, 'x', [], { feeds: 'no', saved: 3 }]) {
      const d = migrateUserData(bad, T0);
      expect(d.version).toBe(1);
      expect(liveFeeds(d).map((f) => f.id)).toEqual([DEFAULT_FEED_ID]);
    }
  });
  it('imports the Phase 1 filter blob into the All feed', () => {
    const d = migrateUserData(null, T0, { journals: ['jacs'], range: '30d' });
    expect(d.feeds[0].filters).toEqual({ ...DEFAULT_FILTERS, journals: ['jacs'], range: '30d' });
  });
  it('repairs partial / older documents', () => {
    const d = migrateUserData(
      {
        version: 0,
        saved: { a: { paper: paper({ doi: 'A' }), saved_at: '2026-12-01T00:00:00Z' }, bad: { paper: null } },
        dismissed: { x: '2026-12-02T00:00:00Z', y: { ts: 'nope' } },
        seen: { z: { ts: '2026-12-03T00:00:00Z' } },
        feeds: [{ id: 'f1', name: '  Photoredox ', filters: { include: ['photoredox*'] } }, { id: 'f1', name: 'dup' }, { name: 'no id' }],
        active: { feed_id: 'missing' },
        settings: { hide_seen: false },
      },
      T0,
    );
    expect(Object.keys(d.saved)).toEqual(['a']);
    expect(d.saved.a.updated_at).toBe('2026-12-01T00:00:00Z');
    expect(d.dismissed.x.ts).toBe('2026-12-02T00:00:00Z');
    expect(d.dismissed.y).toBeUndefined();
    expect(d.seen.z).toBeDefined();
    expect(liveFeeds(d).map((f) => f.id)).toEqual([DEFAULT_FEED_ID, 'f1']);
    expect(d.feeds.find((f) => f.id === 'f1')).toMatchObject({ name: 'Photoredox', filters: { include: ['photoredox*'] } });
    expect(d.active.feed_id).toBe(DEFAULT_FEED_ID); // unknown active feed falls back
    expect(d.settings.hide_seen).toBe(false);
  });
  it('the default feed cannot be a tombstone', () => {
    const d = migrateUserData({ feeds: [{ id: 'all', name: 'All', deleted: true }] }, T0);
    expect(liveFeeds(d).map((f) => f.id)).toEqual(['all']);
  });
  it('round-trips through JSON', () => {
    let d = emptyUserData(T0);
    d = savePaper(d, paper({ doi: 'a', authors: ['X Y'] }), T0);
    d = createFeed(d, 'Mine', { ...DEFAULT_FILTERS, include: ['x'] }, T0, 'f1').data;
    expect(migrateUserData(JSON.parse(JSON.stringify(d)), T0)).toEqual(d);
  });
});

describe('pruning (120 days)', () => {
  it('drops seen and dismissed older than 120 days, keeps newer and saved', () => {
    let d = emptyUserData(T0);
    d.seen.old = { ts: at(-121).toISOString(), updated_at: at(-121).toISOString() };
    d.seen.edge = { ts: at(-119).toISOString(), updated_at: at(-119).toISOString() };
    d.dismissed.old = { ts: at(-200).toISOString(), updated_at: at(-200).toISOString() };
    d.dismissed.new = { ts: at(-1).toISOString(), updated_at: at(-1).toISOString() };
    d = savePaper(d, paper({ doi: 'keep' }), at(-300));
    const p = pruneUserData(d, T0);
    expect(Object.keys(p.seen)).toEqual(['edge']);
    expect(Object.keys(p.dismissed)).toEqual(['new']);
    expect(isSaved(p, 'keep')).toBe(true);
  });
  it('purges old tombstones but keeps recent ones (for sync)', () => {
    let d = emptyUserData(T0);
    d = savePaper(d, paper({ doi: 'a' }), at(-300));
    d = unsavePaper(d, 'a', at(-130));
    d = savePaper(d, paper({ doi: 'b' }), at(-10));
    d = unsavePaper(d, 'b', at(-5));
    const p = pruneUserData(d, T0);
    expect(p.saved.a).toBeUndefined();
    expect(p.saved.b.deleted).toBe(true);
  });
  it('is applied when loading from storage', () => {
    const mem = new Map<string, string>();
    const d = emptyUserData(T0);
    d.seen.old = { ts: at(-500).toISOString(), updated_at: at(-500).toISOString() };
    mem.set(USERDATA_KEY, JSON.stringify(d));
    const loaded = loadUserData({ getItem: (k) => mem.get(k) ?? null, setItem: () => {}, removeItem: () => {} }, T0);
    expect(seenCount(loaded)).toBe(0);
  });
});

describe('seen / dismissed exclusion rules', () => {
  it('dismissed always hidden; seen hidden only with hide_seen', () => {
    let d = emptyUserData(T0);
    d = dismissPaper(d, 'dis', T0);
    markSeen(d, 'seen', T0);
    expect([...hiddenDois(d, true)].sort()).toEqual(['dis', 'seen']);
    expect([...hiddenDois(d, false)]).toEqual(['dis']);
  });
  it('hiddenDois is a snapshot: later marks do not change it', () => {
    const d = emptyUserData(T0);
    const snap = hiddenDois(d, true);
    markSeen(d, 'later', T0);
    expect(snap.has('later')).toBe(false);
    expect(hiddenDois(d, true).has('later')).toBe(true); // visible to the next (re)build
  });
  it('undo of a dismissal makes the paper eligible again; reset seen clears history', () => {
    let d = dismissPaper(emptyUserData(T0), 'p', T0);
    d = undismissPaper(d, 'p', at(0));
    expect(hiddenDois(d, true).has('p')).toBe(false);
    markSeen(d, 's', T0);
    expect(seenCount(d)).toBe(1);
    d = resetSeen(d, at(1));
    expect(seenCount(d)).toBe(0);
    expect(d.seen_reset_at).toBe(at(1).toISOString());
  });
  it('markSeen reports whether anything changed', () => {
    const d = emptyUserData(T0);
    expect(markSeen(d, 'a', T0)).toBe(true);
    expect(markSeen(d, 'a', at(1))).toBe(false);
    expect(d.seen.a.ts).toBe(T0.toISOString());
  });
});

describe('saved', () => {
  it('newest saved first; saving twice keeps saved_at; unsave tombstones; undo restores position', () => {
    let d = emptyUserData(T0);
    d = savePaper(d, paper({ doi: 'a' }), at(0));
    d = savePaper(d, paper({ doi: 'b' }), at(1));
    d = savePaper(d, paper({ doi: 'a' }), at(2));
    expect(savedList(d).map((r) => r.paper.doi)).toEqual(['b', 'a']);
    const savedAt = d.saved.a.saved_at;
    d = unsavePaper(d, 'a', at(3));
    expect(isSaved(d, 'a')).toBe(false);
    expect(savedList(d).map((r) => r.paper.doi)).toEqual(['b']);
    d = savePaper(d, paper({ doi: 'a' }), at(4), savedAt);
    expect(savedList(d).map((r) => r.paper.doi)).toEqual(['b', 'a']);
  });
});

describe('feeds', () => {
  it('create, update, duplicate, delete; "All" is permanent', () => {
    let d = emptyUserData(T0);
    const c = createFeed(d, '  Photo   redox ', { ...DEFAULT_FILTERS, include: ['photoredox*'] }, at(1), 'f1');
    d = c.data;
    expect(d.active.feed_id).toBe('f1');
    expect(d.feeds[1].name).toBe('Photo redox');
    d = updateFeed(d, 'f1', { name: 'Photoredox', filters: { ...DEFAULT_FILTERS, include: ['a'] } }, at(2));
    expect(d.feeds[1]).toMatchObject({ name: 'Photoredox', updated_at: at(2).toISOString() });
    const dup = duplicateFeed(d, 'f1', at(3));
    expect(dup.data.feeds[2].name).toBe('Photoredox copy');
    expect(dup.data.feeds[2].filters.include).toEqual(['a']);
    d = deleteFeed(dup.data, dup.id!, at(4));
    expect(d.active.feed_id).toBe(DEFAULT_FEED_ID);
    expect(liveFeeds(d).map((f) => f.id)).toEqual(['all', 'f1']);
    expect(deleteFeed(d, DEFAULT_FEED_ID, at(5))).toBe(d);
    expect(updateFeed(d, DEFAULT_FEED_ID, { name: 'Renamed' }, at(5)).feeds[0].name).toBe('All');
    expect(setActiveFeed(d, 'nope', at(5))).toBe(d);
  });
});

describe('store', () => {
  it('persists (debounced), notifies, and reloads; quiet seen marks persist too', () => {
    const mem = new Map<string, string>();
    const kv = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    mem.set(LEGACY_FILTERS_KEY, JSON.stringify({ journals: ['angew'], range: 'today' }));
    const s = createUserStore(kv, () => T0, 1);
    expect(s.getState().feeds[0].filters).toMatchObject({ journals: ['angew'], range: 'today' });
    let n = 0;
    s.subscribe(() => n++);
    s.save(paper({ doi: 'a' }));
    s.markSeen('s1');
    expect(n).toBe(1); // markSeen is quiet
    s.flush();
    expect(mem.has(LEGACY_FILTERS_KEY)).toBe(false);
    const again = createUserStore(kv, () => T0, 1).getState();
    expect(isSaved(again, 'a')).toBe(true);
    expect(again.seen.s1).toBeDefined();
    expect(again.feeds[0].filters.journals).toEqual(['angew']);
  });
  it('survives unavailable storage', () => {
    const s = createUserStore(null, () => T0);
    s.save(paper({ doi: 'a' }));
    expect(isSaved(s.getState(), 'a')).toBe(true);
  });
});
