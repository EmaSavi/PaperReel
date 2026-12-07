import { describe, expect, it, vi } from 'vitest';
import { DataError, appendUnique, createDataClient, joinUrl, mergePapers, normalizePaper } from '../data';
import type { DayEntry } from '../types';
import { paper } from './helpers';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const day = (date: string, updated_at = 'u1'): DayEntry => ({ date, file: `papers/${date}.json`, count: 1, updated_at });

describe('joinUrl', () => {
  it('joins without double slashes', () => {
    expect(joinUrl('./data/', '/papers/x.json')).toBe('./data/papers/x.json');
    expect(joinUrl('https://h/p', 'index.json')).toBe('https://h/p/index.json');
  });
});

describe('merge helpers', () => {
  it('mergePapers dedupes by DOI (incoming wins) and sorts newest first', () => {
    const a = paper({ doi: 'a', online_at: '2026-12-06T10:00:00Z', title: 'old' });
    const b = paper({ doi: 'b', online_at: '2026-12-07T10:00:00Z' });
    const a2 = paper({ doi: 'a', online_at: '2026-12-06T10:00:00Z', title: 'new' });
    const merged = mergePapers([a], [b, a2]);
    expect(merged.map((p) => p.doi)).toEqual(['b', 'a']);
    expect(merged[1].title).toBe('new');
  });
  it('appendUnique keeps order and skips known DOIs', () => {
    const a = paper({ doi: 'a' });
    const b = paper({ doi: 'b' });
    expect(appendUnique([a], [a, b, b]).map((p) => p.doi)).toEqual(['a', 'b']);
  });
  it('normalizePaper fills defaults', () => {
    const p = normalizePaper({ doi: '10.1/ABC', title: '  ', abstract: '  ', toc_image_url: '' } as never);
    expect(p).toMatchObject({ doi: '10.1/abc', title: '(untitled)', abstract: null, toc_image_url: null, authors: [], keywords: [], topics: [], url: 'https://doi.org/10.1/abc' });
  });
});

describe('data client', () => {
  const index = { version: 1, generated_at: 'x', retention_days: 90, journals: [], days: [day('2026-12-07')] };

  it('loads and caches the index; requests base/index.json revalidating', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => json(index));
    const c = createDataClient('./data', fetchFn);
    const [a, b] = await Promise.all([c.loadIndex(), c.loadIndex()]);
    expect(a).toBe(b);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith('./data/index.json', { cache: 'no-cache' });
  });

  it('loads a day file once (even concurrently), busting the cache with updated_at', async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => json([paper({ doi: 'a' }), { nonsense: true }]));
    const c = createDataClient('/d', fetchFn);
    const [x, y] = await Promise.all([c.loadDay(day('2026-12-07', 'T1')), c.loadDay(day('2026-12-07', 'T1'))]);
    expect(x).toBe(y);
    expect(x.map((p) => p.doi)).toEqual(['a']); // malformed entries are dropped
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toBe('/d/papers/2026-12-07.json?v=T1');
    await c.loadDay(day('2026-12-07', 'T2')); // new updated_at -> refetch
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(c.loadedPapers()).toHaveLength(2);
  });

  it('does not cache failures (HTTP, network, malformed) and can retry', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json({}, 404))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(json({ not: 'an array' }))
      .mockResolvedValueOnce(json([paper({ doi: 'ok' })]));
    const c = createDataClient('/d', fetchFn);
    const d = day('2026-12-07');
    await expect(c.loadDay(d)).rejects.toMatchObject({ name: 'DataError', status: 404 });
    await expect(c.loadDay(d)).rejects.toBeInstanceOf(DataError);
    await expect(c.loadDay(d)).rejects.toThrow(/Malformed/);
    expect((await c.loadDay(d))[0].doi).toBe('ok');
  });

  it('rejects a malformed index and retries afterwards', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(json({ days: 1 })).mockResolvedValueOnce(json(index));
    const c = createDataClient('/d', fetchFn);
    await expect(c.loadIndex()).rejects.toThrow(/Malformed/);
    expect((await c.loadIndex()).days).toHaveLength(1);
  });

  it('merges several day files into one newest-first list', async () => {
    const files: Record<string, unknown> = {
      '/d/papers/2026-12-07.json?v=u1': [paper({ doi: 'new', online_at: '2026-12-07T08:00:00Z' })],
      '/d/papers/2026-12-06.json?v=u1': [paper({ doi: 'old', online_at: '2026-12-06T08:00:00Z' }), paper({ doi: 'new', online_at: '2026-12-07T08:00:00Z' })],
    };
    const c = createDataClient('/d', async (u) => json(files[u]));
    const days = await Promise.all([c.loadDay(day('2026-12-06')), c.loadDay(day('2026-12-07'))]);
    expect(days.reduce((acc, d) => mergePapers(acc, d), [] as ReturnType<typeof paper>[]).map((p) => p.doi)).toEqual(['new', 'old']);
  });
});
