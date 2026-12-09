import { useEffect, useState } from 'react';
import { API_BASE, apiUrl } from './api';
import type { FetchLike } from './data';
import type { Paper } from './types';

/**
 * Live graphical abstracts: a card whose paper has no image in the data asks the API (`GET /api/toc`), which looks it
 * up on the publisher's image CDN or in PubMed Central for that one paper. Only the card on screen and the next few
 * ask, a few at a time; answers are kept for the session.
 */

/** Journals with no live source (Org. Synth. images are built in the browser; ChemRxiv is not in PMC). */
const NO_LIVE = new Set(['orgsyn', 'chemrxiv']);
const MAX_IN_FLIGHT = 3;

const answers = new Map<string, Promise<string | null>>();
const queue: (() => void)[] = [];
let inFlight = 0;

function pump() {
  while (inFlight < MAX_IN_FLIGHT && queue.length) {
    inFlight++;
    queue.shift()!();
  }
}

export function liveEligible(p: Pick<Paper, 'journal' | 'toc_image_url'>): boolean {
  return !p.toc_image_url && !NO_LIVE.has(p.journal);
}

export function liveImage(p: Pick<Paper, 'doi' | 'journal'>, fetcher: FetchLike = fetch, base: string = API_BASE): Promise<string | null> {
  const hit = answers.get(p.doi);
  if (hit) return hit;
  const job = new Promise<string | null>((resolve) => {
    queue.push(() => {
      const url = `${apiUrl('toc', base)}?${new URLSearchParams({ doi: p.doi, journal: p.journal })}`;
      fetcher(url)
        .then((r) => (r.ok ? r.json() : { url: null }))
        .then((j: { url?: unknown }) => resolve(typeof j?.url === 'string' && /^https:\/\//.test(j.url) ? j.url : null))
        .catch(() => resolve(null))
        .finally(() => {
          inFlight--;
          pump();
        });
    });
    pump();
  });
  answers.set(p.doi, job);
  // a failed or empty answer may change later (CDN, PMC deposit): forget it after 10 minutes
  void job.then((u) => {
    if (!u) setTimeout(() => answers.get(p.doi) === job && answers.delete(p.doi), 600_000);
  });
  return job;
}

/** Start the lookup ahead of time (next cards). */
export function prefetchLiveImage(p: Pick<Paper, 'doi' | 'journal' | 'toc_image_url'>): void {
  if (liveEligible(p)) void liveImage(p);
}

/** URL found live for a paper without an image (null while asking or when there is none). */
export function useLiveImage(p: Pick<Paper, 'doi' | 'journal' | 'toc_image_url'>, enabled: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const ask = enabled && liveEligible(p);
  useEffect(() => {
    setUrl(null);
    if (!ask) return;
    let on = true;
    void liveImage(p).then((u) => on && setUrl(u));
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.doi, ask]);
  return url;
}

/** Tests only. */
export function _resetLiveImages(): void {
  answers.clear();
  queue.length = 0;
  inFlight = 0;
}
