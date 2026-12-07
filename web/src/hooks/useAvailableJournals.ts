import { useEffect, useMemo, useRef, useState } from 'react';
import type { DataClient } from '../data';
import type { FeedIndex } from '../types';

export interface Availability {
  ids: ReadonlySet<string>;
  /** True while the full set of day files is still being scanned. */
  pending: boolean;
}

const CONCURRENCY = 4;

/**
 * Which journals actually have data. If every day in index.json lists its `journals`, that is used.
 * Otherwise day files are scanned (cached, 4 at a time) once `active` first becomes true.
 */
export function useAvailableJournals(client: DataClient, index: FeedIndex | null, active: boolean): Availability {
  const fromIndex = useMemo(() => {
    if (!index || !index.days.every((d) => Array.isArray(d.journals))) return null;
    return new Set(index.days.flatMap((d) => d.journals ?? []));
  }, [index]);

  const [scanned, setScanned] = useState<{ ids: Set<string>; done: boolean }>({ ids: new Set(), done: false });
  const started = useRef(false);

  useEffect(() => {
    if (!index || fromIndex || !active || started.current) return;
    started.current = true;
    const ids = new Set(client.loadedPapers().map((p) => p.journal));
    setScanned({ ids: new Set(ids), done: false });
    const days = [...index.days];
    let next = 0;
    const worker = async () => {
      while (next < days.length) {
        const day = days[next++];
        try {
          for (const p of await client.loadDay(day)) ids.add(p.journal);
          setScanned({ ids: new Set(ids), done: false });
        } catch {
          /* a failing day just doesn't contribute */
        }
      }
    };
    void Promise.all(Array.from({ length: CONCURRENCY }, worker)).then(() => setScanned({ ids: new Set(ids), done: true }));
  }, [client, index, fromIndex, active]);

  if (fromIndex) return { ids: fromIndex, pending: false };
  if (!started.current && client) {
    const seen = new Set(client.loadedPapers().map((p) => p.journal));
    return { ids: seen, pending: true };
  }
  return { ids: scanned.ids, pending: !scanned.done };
}
