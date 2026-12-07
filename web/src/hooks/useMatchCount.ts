import { useEffect, useMemo, useState } from 'react';
import type { DataClient } from '../data';
import { filterPapers, selectDays, withDefaultJournals, type Filters } from '../filters';
import type { FeedIndex, Paper } from '../types';

const MAX_DAYS = 14;

export interface MatchCount {
  count: number;
  total: number;
  days: number;
  /** More days in range than we scan. */
  truncated: boolean;
  pending: boolean;
}

/** Counts papers matching `filters` among the newest day files in range (cached by the data client). */
export function useMatchCount(client: DataClient, index: FeedIndex | null, rawFilters: Filters, active: boolean): MatchCount {
  const filters = useMemo(() => (index ? withDefaultJournals(rawFilters, index.journals) : rawFilters), [rawFilters, index]);
  const [papers, setPapers] = useState<Paper[]>([]);
  const [pending, setPending] = useState(false);
  const [now] = useState(() => new Date());
  const days = useMemo(() => (index ? selectDays(index.days, filters, now) : []), [index, filters.range, filters.from, filters.to, filters.journals.join('|'), now]); // eslint-disable-line react-hooks/exhaustive-deps
  const scanned = days.slice(0, MAX_DAYS);

  useEffect(() => {
    if (!active || scanned.length === 0) {
      setPapers([]);
      return;
    }
    let alive = true;
    setPending(true);
    Promise.all(scanned.map((d) => client.loadDay(d).catch(() => [] as Paper[]))).then((r) => {
      if (!alive) return;
      setPapers(r.flat());
      setPending(false);
    });
    return () => {
      alive = false;
    };
  }, [client, active, days]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = useMemo(() => (active ? filterPapers(papers, filters, now).length : 0), [active, papers, filters, now]);
  return { count, total: papers.length, days: scanned.length, truncated: days.length > MAX_DAYS, pending };
}
