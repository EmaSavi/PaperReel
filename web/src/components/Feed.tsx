import { prefetchLiveImage } from '../liveImage';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { PaperActions } from '../actions';
import type { DataClient } from '../data';
import type { Filters } from '../filters';
import { useFeedData } from '../hooks/useFeedData';
import type { FeedIndex, Paper } from '../types';
import { Card, SkeletonCard, StateCard } from './Card';
import type { PullHandle } from './PullIndicator';

/** Cards rendered on each side of the current one. */
const WINDOW = 3;
const PRELOAD_AHEAD = 3;
const WHEEL_MIN_DELTA = 4;
const WHEEL_LOCK_MS = 450;
const WHEEL_QUIET_MS = 140;

export interface FeedHandle {
  step(delta: number): void;
  /** Slide out and dismiss the paper currently shown ("not interested"). */
  dismissCurrent(): void;
  /** Bring a dismissed paper back and scroll to it (undo). */
  restore(doi: string): void;
}

interface Props {
  client: DataClient;
  index: FeedIndex;
  filters: Filters;
  /** Seen/dismissed snapshot taken when this feed was built. Never re-applied while scrolling. */
  hidden: ReadonlySet<string>;
  seed: number;
  /** False while another view covers the feed (no seen tracking). */
  active: boolean;
  saved: ReadonlySet<string>;
  actions: PaperActions;
  onDismissed: (paper: Paper) => void;
  onSeen: (doi: string) => void;
  onRefresh: () => void;
  /** Visual pull-to-refresh indicator (rendered by App so it survives the rebuild). */
  pull?: RefObject<PullHandle | null>;
  onOpenAbstract: (paper: Paper) => void;
  onOpenSettings: () => void;
  onPosition: (position: { index: number; total: number; paper: Paper | null }) => void;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const Feed = forwardRef<FeedHandle, Props>(function Feed({ client, index, filters, hidden, seed, active, saved, actions, onDismissed, onSeen, onRefresh, pull, onOpenAbstract, onOpenSettings, onPosition }, ref) {
  const scroller = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(0);
  const [cur, setCur] = useState(0);
  const curRef = useRef(0);
  const hRef = useRef(0);
  const pending = useRef<{ index: number; timer: number } | null>(null);
  const data = useFeedData(client, index, filters, cur, hidden, seed);
  const { status, tail, now } = data;
  // Dismissed papers leave only after their slide-out; nothing else is ever removed under the user.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [leaving, setLeaving] = useState<string | null>(null);
  const [entering, setEntering] = useState<string | null>(null);
  const papers = useMemo(() => (removed.size ? data.papers.filter((p) => !removed.has(p.doi)) : data.papers), [data.papers, removed]);
  const papersRef = useRef(papers);
  papersRef.current = papers;
  const journals = useMemo(() => new Map(index.journals.map((j) => [j.id, j])), [index]);

  const total = status === 'ready' ? papers.length + 1 : 1; // +1 tail card
  const totalRef = useRef(total);
  totalRef.current = total;

  // Measure the viewport; keep the current card aligned on resize/rotation.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const next = el.clientHeight;
      if (next !== hRef.current) {
        hRef.current = next;
        setH(next);
        el.scrollTop = curRef.current * next;
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const goTo = useCallback((i: number) => {
    const el = scroller.current;
    if (!el || !hRef.current) return;
    const target = Math.max(0, Math.min(totalRef.current - 1, i));
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = { index: target, timer: window.setTimeout(() => (pending.current = null), 900) };
    el.scrollTo({ top: target * hRef.current, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, []);

  const step = useCallback((d: number) => goTo((pending.current?.index ?? curRef.current) + d), [goTo]);

  const leave = useCallback((p: Paper) => setLeaving((l) => l ?? p.doi), []);
  const leftRef = useRef(onDismissed);
  leftRef.current = onDismissed;
  const left = useCallback((p: Paper) => {
    setLeaving(null);
    const list = papersRef.current;
    const i = list.findIndex((x) => x.doi === p.doi);
    setRemoved((r) => new Set(r).add(p.doi));
    setEntering(list[i + 1]?.doi ?? null);
    leftRef.current(p);
  }, []);
  useEffect(() => {
    if (!entering) return;
    const t = window.setTimeout(() => setEntering(null), 400);
    return () => window.clearTimeout(t);
  }, [entering]);

  const restoreTo = useRef<string | null>(null);
  useImperativeHandle(
    ref,
    () => ({
      step,
      dismissCurrent() {
        const p = papersRef.current[pending.current?.index ?? curRef.current];
        if (p) leave(p);
      },
      restore(doi) {
        restoreTo.current = doi;
        setRemoved((r) => {
          const n = new Set(r);
          n.delete(doi);
          return n;
        });
      },
    }),
    [step, leave],
  );
  // After an undo, jump to the restored paper (instantly: the list shifted under the scroll position).
  useLayoutEffect(() => {
    const doi = restoreTo.current;
    const el = scroller.current;
    if (!doi || !el || !hRef.current) return;
    const i = papers.findIndex((p) => p.doi === doi);
    if (i < 0) return;
    restoreTo.current = null;
    el.style.scrollSnapType = 'none';
    el.scrollTop = i * hRef.current;
    el.style.scrollSnapType = '';
    curRef.current = i;
    setCur(i);
  }, [papers]);

  // Pull down at the very top = refresh (rebuilds the feed, re-applying seen/dismissed).
  // Axis-locked: only a clearly vertical downward drag counts; horizontal swipes and scrolling never trigger it.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const THRESHOLD = 110;
    let y0 = -1;
    let x0 = 0;
    let axis: '' | 'x' | 'y' = '';
    const start = (e: TouchEvent) => {
      y0 = el.scrollTop <= 1 && curRef.current === 0 && e.touches.length === 1 ? e.touches[0].clientY : -1;
      x0 = e.touches[0].clientX;
      axis = '';
    };
    const move = (e: TouchEvent) => {
      if (y0 < 0) return;
      const dx = e.touches[0].clientX - x0;
      const dy = e.touches[0].clientY - y0;
      if (!axis && Math.max(Math.abs(dx), Math.abs(dy)) > 8) axis = Math.abs(dy) > Math.abs(dx) * 1.2 ? 'y' : 'x';
      if (axis === 'y' && dy > 0 && el.scrollTop <= 1) pull?.current?.move(dy, THRESHOLD);
      else pull?.current?.release();
    };
    const end = (e: TouchEvent) => {
      const t = e.changedTouches[0];
      const go = y0 >= 0 && axis === 'y' && t.clientY - y0 > THRESHOLD && el.scrollTop <= 1;
      y0 = -1;
      axis = '';
      if (go) onRefresh();
      else pull?.current?.release();
    };
    const cancel = () => {
      y0 = -1;
      pull?.current?.release();
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end, { passive: true });
    el.addEventListener('touchcancel', cancel, { passive: true });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', cancel);
    };
  }, [onRefresh, pull]);

  // Track the current card from scroll position (rAF-throttled).
  const raf = useRef(0);
  const onScroll = useCallback(() => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const el = scroller.current;
      if (!el || !hRef.current) return;
      const i = Math.max(0, Math.min(totalRef.current - 1, Math.round(el.scrollTop / hRef.current)));
      if (pending.current && Math.abs(el.scrollTop - pending.current.index * hRef.current) < 2) {
        window.clearTimeout(pending.current.timer);
        pending.current = null;
      }
      if (i !== curRef.current) {
        curRef.current = i;
        setCur(i);
      }
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  // Desktop wheel / trackpad: exactly one card per gesture.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let lockedUntil = 0;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // pinch-zoom / horizontal
      e.preventDefault();
      const t = performance.now();
      if (t < lockedUntil) {
        lockedUntil = Math.max(lockedUntil, t + WHEEL_QUIET_MS); // momentum tail keeps the lock alive
        return;
      }
      if (Math.abs(e.deltaY) < WHEEL_MIN_DELTA) return;
      lockedUntil = t + WHEEL_LOCK_MS;
      step(e.deltaY > 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [step]);

  // Preload the next few graphical abstracts.
  const preloaded = useRef(new Map<string, HTMLImageElement>());
  useEffect(() => {
    for (let k = 1; k <= PRELOAD_AHEAD; k++) {
      const next = papers[cur + k];
      if (next) prefetchLiveImage(next);
      const url = next?.toc_image_url;
      if (!url || preloaded.current.has(url)) continue;
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.src = url;
      preloaded.current.set(url, img);
    }
  }, [papers, cur]);

  useEffect(() => {
    onPosition({ index: cur, total: status === 'ready' ? papers.length : 0, paper: papers[cur] ?? null });
  }, [cur, papers, status, onPosition]);

  const toTop = useCallback(() => goTo(0), [goTo]);

  const renderItem = (i: number) => {
    if (status === 'ready' && i < papers.length) {
      const p = papers[i];
      return (
        <Card
          key={p.doi}
          paper={p}
          journal={journals.get(p.journal)}
          now={now}
          saved={saved.has(p.doi)}
          leaving={leaving === p.doi}
          entering={entering === p.doi}
          trackSeen={active}
          actions={actions}
          onOpenAbstract={onOpenAbstract}
          onLeave={leave}
          onLeft={left}
          onSeen={onSeen}
        />
      );
    }
    const key = `state-${status}-${tail}`;
    if (status === 'loading' || (status === 'ready' && tail === 'more')) return <SkeletonCard key={key} />;
    if (status === 'error' || (status === 'ready' && tail === 'error')) {
      return <StateCard key={key} title="Couldn't load papers" text="Check your connection and try again." actions={[{ label: 'Retry', onClick: data.retry, primary: true }]} />;
    }
    if (status === 'empty') {
      return (
        <StateCard
          key={key}
          title="No papers to show"
          text="Nothing matches, or you've already seen it all. Adjust the filters, or show seen papers."
          actions={[{ label: 'Change filters', onClick: onOpenSettings, primary: true }]}
        />
      );
    }
    return (
      <StateCard
        key={key}
        title="You're all caught up"
        text="That's every paper in this range."
        actions={[
          { label: 'Refresh', onClick: onRefresh, primary: true },
          { label: 'Back to top', onClick: toTop },
          { label: 'Change filters', onClick: onOpenSettings },
        ]}
      />
    );
  };

  const start = Math.max(0, cur - WINDOW);
  const end = Math.min(total - 1, cur + WINDOW);
  const items = [];
  if (h > 0) for (let i = start; i <= end; i++) items.push(renderItem(i));

  return (
    <div ref={scroller} className="feed" style={{ '--card-h': `${h}px` } as CSSProperties} onScroll={onScroll} tabIndex={-1} aria-label="Papers">
      <div className="feed__spacer" style={{ height: start * h }} />
      {items}
      <div className="feed__spacer" style={{ height: Math.max(0, total - 1 - end) * h }} />
    </div>
  );
});
