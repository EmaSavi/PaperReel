import { forwardRef, useImperativeHandle, useRef } from 'react';

export interface PullHandle {
  /** Finger is dragging down by `dy` px; `threshold` is the release distance that triggers a refresh. */
  move(dy: number, threshold: number): void;
  /** Gesture ended without triggering: slide away. */
  release(): void;
  /** Refreshing: show the spinner (stays at least MIN_SPIN_MS). */
  spin(): void;
  /** Refresh finished. */
  done(): void;
}

const MIN_SPIN_MS = 700;

/** Arrow that rotates past the threshold, spinner while refreshing. Driven imperatively (no re-render per touchmove). */
export const PullIndicator = forwardRef<PullHandle>(function PullIndicator(_, ref) {
  const root = useRef<HTMLDivElement>(null);
  const spinning = useRef(false);
  const since = useRef(0);
  const timer = useRef(0);

  const place = (y: number, opacity: number, animate: boolean) => {
    const el = root.current;
    if (!el) return;
    el.style.transition = animate ? '' : 'none';
    el.style.transform = `translate(-50%, ${y}px)`;
    el.style.opacity = String(opacity);
  };
  const hide = () => {
    spinning.current = false;
    root.current?.classList.remove('is-spinning', 'is-ready');
    place(-36, 0, true);
  };

  useImperativeHandle(ref, () => ({
    move(dy, threshold) {
      const el = root.current;
      if (!el || spinning.current) return;
      const p = Math.min(dy / threshold, 1.5);
      el.classList.toggle('is-ready', dy >= threshold);
      el.style.setProperty('--rot', `${Math.min(p, 1) * 180}deg`);
      place(Math.min(dy * 0.45, 70) - 36, Math.min(1, dy / (threshold * 0.45)), false);
    },
    release() {
      if (!spinning.current) hide();
    },
    spin() {
      window.clearTimeout(timer.current);
      spinning.current = true;
      since.current = performance.now();
      root.current?.classList.add('is-spinning');
      root.current?.classList.remove('is-ready');
      place(18, 1, true);
    },
    done() {
      if (!spinning.current) return;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(hide, Math.max(0, MIN_SPIN_MS - (performance.now() - since.current)));
    },
  }));

  return (
    <div ref={root} className="ptr" aria-hidden="true">
      <svg className="ptr__arrow" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 5v14M6 13l6 6 6-6" />
      </svg>
      <svg className="ptr__spinner" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
        <path d="M12 3a9 9 0 1 0 9 9" />
      </svg>
    </div>
  );
});
