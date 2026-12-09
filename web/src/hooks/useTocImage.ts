import { useCallback, useEffect, useRef, useState } from 'react';
import { apiReachable, imgProxyUrl } from '../api';

/**
 * Graphical-abstract source with a one-shot proxy fallback: the direct (no-referrer) URL first; if it
 * fails and the API answers a cheap health check, retry once via `${API}/img?u=…`; then give up (`failed`).
 * `proxy: false` (browser-only images, see browserImage.ts): no proxy retry, straight to the fallback card.
 */
export function useTocImage(url: string | null, { proxy = true }: { proxy?: boolean } = {}): { src: string | null; failed: boolean; onError: () => void } {
  const [via, setVia] = useState<'direct' | 'proxy'>('direct');
  const [failed, setFailed] = useState(!url);
  const [prevUrl, setPrevUrl] = useState(url);
  if (prevUrl !== url) {
    // a new URL (e.g. found live after the card mounted): start over
    setPrevUrl(url);
    setVia('direct');
    setFailed(!url);
  }
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const onError = useCallback(() => {
    if (via === 'proxy' || !proxy || !url || !imgProxyUrl(url)) {
      setFailed(true);
      return;
    }
    void apiReachable().then((ok) => {
      if (!alive.current) return;
      if (ok) setVia('proxy');
      else setFailed(true);
    });
  }, [via, url, proxy]);

  const src = !url ? null : via === 'proxy' ? (imgProxyUrl(url) ?? url) : url;
  return { src, failed: failed || !url, onError };
}
