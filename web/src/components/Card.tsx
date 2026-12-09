import { memo, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import type { PaperActions } from '../actions';
import { haptic } from '../download';
import { cardImage } from '../browserImage';
import { categorize, categoryColor, categoryLabel, categoryShort } from '../categories';
import { useTocImage } from '../hooks/useTocImage';
import { useLiveImage } from '../liveImage';
import { cardChips, formatAuthors, relativeDate } from '../format';
import type { JournalInfo, Paper } from '../types';
import { ActionRail } from './ActionRail';
import { BookmarkIcon, ExternalIcon } from './Icons';
import { JournalChip, accentStyle } from './JournalChip';

interface Props {
  paper: Paper;
  journal: JournalInfo | undefined;
  now: Date;
  saved: boolean;
  /** Slide-out animation requested (swipe, X key, button). */
  leaving: boolean;
  /** Fade/slide in (the card that replaces a dismissed one). */
  entering: boolean;
  /** Count this card as seen after 1.5 s at >= 50% visibility. */
  trackSeen: boolean;
  actions: PaperActions;
  onOpenAbstract: (paper: Paper) => void;
  /** User asked to dismiss: Feed starts the slide-out. */
  onLeave: (paper: Paper) => void;
  /** Slide-out finished: Feed removes the card. */
  onLeft: (paper: Paper) => void;
  onSeen: (doi: string) => void;
}

const AXIS_LOCK_PX = 10;
const TAP_MS = 250;
const SEEN_MS = 1500;
export const LEAVE_MS = 280;
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Burst {
  id: number;
  x: number;
  y: number;
}

function CardImpl({ paper, journal, now, saved, leaving, entering, trackSeen, actions, onOpenAbstract, onLeave, onLeft, onSeen }: Props) {
  const abbrev = journal?.abbrev ?? paper.journal;
  const accent = journal?.accent;
  const base = cardImage(paper);
  const baseToc = useTocImage(base.url, { proxy: base.proxy });
  // no image in the data (or the DOI-built one is not online): look it up live
  const live = useLiveImage(paper, base.url === null || (!!base.derived && baseToc.failed));
  const liveToc = useTocImage(live, { proxy: true });
  const img = live ? { url: live, proxy: true, light: true } : base;
  const toc = live ? liveToc : baseToc;
  const [loaded, setLoaded] = useState(false);
  const [bursts, setBursts] = useState<Burst[]>([]);
  const imgRef = useRef<HTMLImageElement>(null);
  const root = useRef<HTMLElement>(null);

  // Images served from cache can finish before React attaches handlers.
  const { onError: tocError, src: tocSrc } = toc;
  useEffect(() => {
    const el = imgRef.current;
    if (el?.complete && el.getAttribute('src')) {
      if (el.naturalWidth > 0) setLoaded(true);
      else tocError();
    }
  }, [tocSrc, tocError]);

  // Seen: >= 50% visible for 1.5 s continuously (and the tab is visible).
  useEffect(() => {
    const el = root.current;
    if (!trackSeen || !el || typeof IntersectionObserver === 'undefined') return;
    let timer = 0;
    const stop = () => {
      window.clearTimeout(timer);
      timer = 0;
    };
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.intersectionRatio >= 0.5) {
          if (!timer) timer = window.setTimeout(() => document.visibilityState === 'visible' && onSeen(paper.doi), SEEN_MS);
        } else stop();
      },
      { threshold: [0, 0.5, 1] },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      stop();
    };
  }, [trackSeen, paper.doi, onSeen]);

  // Slide-out: wait for the CSS transition, then let the feed drop the card.
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(() => onLeft(paper), reduced() ? 0 : LEAVE_MS + 20);
    return () => window.clearTimeout(t);
  }, [leaving, onLeft, paper]);

  // ---- gestures: tap / double-tap / horizontal swipe -------------------------
  const g = useRef({ id: -1, x0: 0, y0: 0, t0: 0, axis: '' as '' | 'x' | 'y', dx: 0, lastTap: null as null | { t: number; x: number; y: number }, timer: 0, burstId: 0 });
  useEffect(() => () => window.clearTimeout(g.current.timer), []);

  const setDrag = (dx: number) => {
    const el = root.current;
    if (!el) return;
    const w = el.clientWidth || 1;
    el.style.transition = 'none';
    el.style.transform = dx ? `translateX(${dx}px) rotate(${(dx / w) * 10}deg)` : '';
    el.style.opacity = dx ? String(Math.max(0.4, 1 + dx / (w * 1.2))) : '';
  };
  const snapBack = () => {
    const el = root.current;
    if (!el) return;
    el.style.transition = reduced() ? 'none' : 'transform 0.22s var(--ease), opacity 0.22s';
    el.style.transform = '';
    el.style.opacity = '';
    window.setTimeout(() => {
      if (root.current) root.current.style.transition = '';
    }, 260);
  };

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (leaving || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if ((e.target as Element).closest('a,button')) return;
    Object.assign(g.current, { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), axis: '', dx: 0 });
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const s = g.current;
    if (e.pointerId !== s.id) return;
    const dx = e.clientX - s.x0;
    const dy = e.clientY - s.y0;
    if (!s.axis && Math.max(Math.abs(dx), Math.abs(dy)) > AXIS_LOCK_PX) {
      s.axis = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y'; // biased towards vertical so scrolling is never hijacked
      if (s.axis === 'x' && e.pointerType !== 'mouse') {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* pointer already gone */
        }
      }
    }
    if (s.axis === 'x' && e.pointerType !== 'mouse') {
      s.dx = Math.min(0, dx); // only leftwards
      setDrag(s.dx);
    }
  };
  const finish = (e: PointerEvent<HTMLElement>, cancelled: boolean) => {
    const s = g.current;
    if (e.pointerId !== s.id) return;
    s.id = -1;
    const dt = performance.now() - s.t0;
    if (s.axis === 'x') {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* not captured */
      }
      const w = root.current?.clientWidth ?? 360;
      const fast = s.dx < -40 && -s.dx / Math.max(dt, 1) > 0.5;
      if (!cancelled && (s.dx < -Math.min(120, w * 0.3) || fast)) {
        haptic();
        onLeave(paper);
      } else snapBack();
      return;
    }
    if (cancelled || s.axis === 'y' || e.pointerType === 'mouse' && dt > 500) return;
    // tap: wait TAP_MS for a possible second tap
    const t = performance.now();
    const prev = s.lastTap;
    if (prev && t - prev.t < TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 40) {
      window.clearTimeout(s.timer);
      s.lastTap = null;
      const r = e.currentTarget.getBoundingClientRect();
      const id = ++s.burstId;
      setBursts((b) => [...b, { id, x: e.clientX - r.left, y: e.clientY - r.top }]);
      haptic();
      actions.save(paper);
    } else {
      s.lastTap = { t, x: e.clientX, y: e.clientY };
      window.clearTimeout(s.timer);
      s.timer = window.setTimeout(() => {
        s.lastTap = null;
        onOpenAbstract(paper);
      }, TAP_MS);
    }
  };

  const fallback = toc.failed;
  const cats = categorize(paper);
  const chips = cardChips(paper, Math.max(1, 4 - cats.length));
  const authors = formatAuthors(paper.authors);

  const stop = (e: MouseEvent) => e.stopPropagation();

  return (
    <article
      ref={root}
      className={`card${leaving ? ' card--leaving' : ''}${entering ? ' card--entering' : ''}`}
      style={accentStyle(accent)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
    >
      <div className="card__art">
        <div className={`card__frame${fallback ? ' card__frame--fallback' : img.light && loaded ? ' card__frame--light' : ''}`}>
          {toc.src && !fallback && (
            <img
              ref={imgRef}
              className={`card__img${loaded ? ' is-loaded' : ''}`}
              src={toc.src}
              alt={`Graphical abstract: ${paper.title}`}
              referrerPolicy="no-referrer"
              decoding="async"
              draggable={false}
              onLoad={() => setLoaded(true)}
              onError={toc.onError}
            />
          )}
          {fallback && (
            <div className="card__fallback" aria-hidden="true">
              <span className="card__fallback-journal">{abbrev}</span>
              <span className="card__fallback-title">{paper.title}</span>
            </div>
          )}
        </div>
      </div>

      <div className="card__info">
        <div className="card__meta">
          <JournalChip abbrev={abbrev} accent={accent} />
          <time className="card__date" dateTime={paper.date}>
            {relativeDate(paper.date, now)}
          </time>
          <a className="open-btn" href={`https://doi.org/${paper.doi}`} target="_blank" rel="noopener noreferrer" onClick={stop}>
            Open <ExternalIcon />
          </a>
        </div>
        <h2 className={`card__title${fallback ? ' sr-only' : ''}`}>{paper.title}</h2>
        {authors && <p className="card__authors">{authors}</p>}
        {paper.abstract && <p className="card__teaser">{paper.abstract}</p>}
        {chips.length + cats.length > 0 && (
          <ul className="card__chips">
            {cats.map((c) => (
              <li key={`cat:${c}`} className="card__cat" style={{ '--cat': categoryColor(c) } as CSSProperties} title={categoryLabel(c)}>
                {categoryShort(c)}
              </li>
            ))}
            {chips.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        )}
        {/* Action row at the bottom of the card on mobile: never covers the image or the title. */}
        <ActionRail className="rail--card" paper={paper} saved={saved} actions={actions} onDismiss={onLeave} />
      </div>

      {bursts.map((b) => (
        <span key={b.id} className="burst" style={{ left: b.x, top: b.y }} onAnimationEnd={() => setBursts((all) => all.filter((x) => x.id !== b.id))} aria-hidden="true">
          <BookmarkIcon filled size={64} />
        </span>
      ))}
    </article>
  );
}

export const Card = memo(CardImpl);

export function SkeletonCard() {
  return (
    <article className="card card--skeleton" aria-busy="true" aria-label="Loading papers">
      <div className="card__art">
        <div className="card__frame skeleton" />
      </div>
      <div className="card__info">
        <div className="card__meta">
          <span className="skeleton sk-chip" />
          <span className="skeleton sk-date" />
        </div>
        <span className="skeleton sk-line" style={{ width: '94%', height: 22 }} />
        <span className="skeleton sk-line" style={{ width: '78%', height: 22 }} />
        <span className="skeleton sk-line" style={{ width: '52%', height: 14, marginTop: 4 }} />
      </div>
    </article>
  );
}

interface StateProps {
  title: string;
  text?: string;
  actions?: { label: string; onClick: () => void; primary?: boolean }[];
}

export function StateCard({ title, text, actions }: StateProps) {
  return (
    <article className="card card--state">
      <div className="state">
        <h2 className="state__title">{title}</h2>
        {text && <p className="state__text">{text}</p>}
        {actions && (
          <div className="state__actions">
            {actions.map((a) => (
              <button key={a.label} type="button" className={`btn${a.primary ? ' btn--primary' : ''}`} onClick={a.onClick}>
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
