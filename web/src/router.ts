import { useSyncExternalStore } from 'react';

/** Tiny hash router (GitHub Pages friendly): `#/saved` = saved view, anything else = feed. */
export type Route = 'feed' | 'saved';

export const parseRoute = (hash: string): Route => (/^#\/?saved\/?$/.test(hash) ? 'saved' : 'feed');

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  window.addEventListener('hashchange', fn);
  window.addEventListener('popstate', fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('hashchange', fn);
    window.removeEventListener('popstate', fn);
  };
}

const snapshot = (): Route => parseRoute(window.location.hash);

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, snapshot, () => 'feed');
}

/** Pushes a history entry (marked, so `back()` knows it can pop it). */
export function navigate(route: Route): void {
  if (snapshot() === route) return;
  if (route === 'saved') history.pushState({ pr: 1 }, '', '#/saved');
  else history.pushState({ pr: 1 }, '', window.location.pathname + window.location.search);
  emit();
}

/** Leave the saved view: pop our own history entry, or replace it when the page was opened on #/saved. */
export function leaveSaved(): void {
  if (history.state && (history.state as { pr?: number }).pr === 1) history.back();
  else {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    emit();
  }
}
