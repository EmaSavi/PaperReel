import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { appendUnique, type DataClient } from '../data';
import { orderDays, prepareDay, withDefaultJournals, type Filters } from '../filters';
import type { FeedIndex, Paper } from '../types';

/** Keep this many papers loaded beyond the current card. */
export const PREFETCH_AHEAD = 8;

export type FeedStatus = 'loading' | 'empty' | 'error' | 'ready';
export type TailState = 'more' | 'error' | 'end';

export interface FeedData {
  status: FeedStatus;
  papers: Paper[];
  tail: TailState;
  retry: () => void;
  now: Date;
}

interface State {
  papers: Paper[];
  pos: number; // next day in the queue
  error: boolean;
}

/**
 * Loads day files lazily, newest first, as `cursor` approaches the end of what is loaded.
 * The component using it is keyed by the filters, so changing filters = fresh state.
 */
export function useFeedData(client: DataClient, index: FeedIndex, rawFilters: Filters, cursor: number, hidden: ReadonlySet<string>, seed: number): FeedData {
  const [now] = useState(() => new Date());
  const filters = useMemo(() => withDefaultJournals(rawFilters, index.journals), [rawFilters, index]);
  const queue = useMemo(() => orderDays(index.days, filters, now, seed), [index, filters, now, seed]);
  const [state, setState] = useState<State>({ papers: [], pos: 0, error: false });
  const inflight = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const hasMore = state.pos < queue.length;
  const wantMore = state.papers.length < cursor + PREFETCH_AHEAD;

  useEffect(() => {
    if (!hasMore || !wantMore || state.error || inflight.current) return;
    inflight.current = true;
    const pos = state.pos;
    client
      .loadDay(queue[pos])
      .then((day) => {
        inflight.current = false;
        if (!alive.current) return;
        const fresh = prepareDay(day, filters, now, { hidden, seed, dayKey: queue[pos].date });
        setState((s) => (s.pos === pos ? { papers: appendUnique(s.papers, fresh), pos: pos + 1, error: false } : s));
      })
      .catch(() => {
        inflight.current = false;
        if (alive.current) setState((s) => ({ ...s, error: true }));
      });
  }, [client, queue, filters, now, hidden, seed, hasMore, wantMore, state.pos, state.error, state.papers.length]);

  const retry = useCallback(() => setState((s) => ({ ...s, error: false })), []);

  let status: FeedStatus;
  if (state.papers.length > 0) status = 'ready';
  else if (state.error) status = 'error';
  else if (hasMore) status = 'loading';
  else status = 'empty';

  const tail: TailState = state.error ? 'error' : hasMore ? 'more' : 'end';
  return { status, papers: state.papers, tail, retry, now };
}
