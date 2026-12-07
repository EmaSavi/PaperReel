/** Service-worker registration. Production builds only; the app is a plain website without it. */
export function registerServiceWorker(onUpdate: (apply: () => void) => void): () => void {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => {};
  let applying = false;
  let stopped = false;
  const cleanups: (() => void)[] = [];

  // Reload once, and only when the user asked for the update (the very first install also fires controllerchange).
  const onController = () => {
    if (applying && !stopped) location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', onController);
  cleanups.push(() => navigator.serviceWorker.removeEventListener('controllerchange', onController));

  const start = () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        if (stopped) return;
        const notify = () => {
          if (reg.waiting && navigator.serviceWorker.controller) {
            onUpdate(() => {
              applying = true;
              reg.waiting?.postMessage({ type: 'SKIP_WAITING' });
            });
          }
        };
        notify();
        reg.addEventListener('updatefound', () => {
          const w = reg.installing;
          w?.addEventListener('statechange', () => w.state === 'installed' && notify());
        });
        const onVis = () => document.visibilityState === 'visible' && void reg.update().catch(() => {});
        document.addEventListener('visibilitychange', onVis);
        cleanups.push(() => document.removeEventListener('visibilitychange', onVis));
      })
      .catch(() => {
        /* no SW: fine */
      });
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });

  return () => {
    stopped = true;
    cleanups.forEach((f) => f());
  };
}
