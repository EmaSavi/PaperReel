import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { CloseIcon } from './Icons';

interface Props {
  open: boolean;
  onClose: () => void;
  label: string;
  /** "side" turns into a right-hand panel on desktop; "bottom" stays a bottom sheet. */
  variant: 'bottom' | 'side';
  children: ReactNode;
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

/** Always mounted so it can animate with transform/opacity only; `inert` while closed. */
export function Sheet({ open, onClose, label, variant, children }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const drag = useRef<{ id: number; y0: number; samples: { t: number; y: number }[]; h: number } | null>(null);
  const settle = useRef(0);

  const resetInline = () => {
    const p = panel.current;
    if (p) {
      p.style.transform = '';
      p.style.transition = '';
    }
    if (backdrop.current) {
      backdrop.current.style.opacity = '';
      backdrop.current.style.transition = '';
    }
  };

  useEffect(() => {
    if (open) {
      window.clearTimeout(settle.current);
      resetInline();
      returnTo.current = document.activeElement as HTMLElement | null;
      panel.current?.focus({ preventScroll: true });
      if (panel.current) panel.current.scrollTop = 0;
    } else if (returnTo.current) {
      returnTo.current.focus?.({ preventScroll: true });
      returnTo.current = null;
    }
  }, [open]);

  // ---- drag the handle down to dismiss (distance or velocity) --------------------
  const onHandleDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const p = panel.current;
    if (!p) return;
    window.clearTimeout(settle.current);
    drag.current = { id: e.pointerId, y0: e.clientY, samples: [{ t: performance.now(), y: e.clientY }], h: p.offsetHeight };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already gone */
    }
    p.style.transition = 'none';
    if (backdrop.current) backdrop.current.style.transition = 'none';
  };
  const onHandleMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const dy = Math.max(0, e.clientY - d.y0);
    const t = performance.now();
    d.samples.push({ t, y: e.clientY });
    while (d.samples.length > 2 && t - d.samples[0].t > 120) d.samples.shift();
    if (panel.current) panel.current.style.transform = `translateY(${dy}px)`;
    if (backdrop.current) backdrop.current.style.opacity = String(Math.max(0, 1 - dy / Math.max(d.h, 1)));
  };
  const onHandleUp = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    drag.current = null;
    const p = panel.current;
    if (!p) return;
    const dy = Math.max(0, e.clientY - d.y0);
    const first = d.samples[0];
    const last = d.samples[d.samples.length - 1];
    const v = last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0; // px/ms, downwards positive
    const close = !cancelled && (dy > d.h * 0.3 || (v > 0.5 && dy > 16));
    const ms = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240;
    p.style.transition = `transform ${ms}ms var(--ease)`;
    if (backdrop.current) backdrop.current.style.transition = `opacity ${ms}ms ease-out`;
    if (close) {
      p.style.transform = 'translateY(100%)';
      if (backdrop.current) backdrop.current.style.opacity = '0';
      onClose();
      settle.current = window.setTimeout(resetInline, ms + 120);
    } else {
      p.style.transform = '';
      if (backdrop.current) backdrop.current.style.opacity = '';
      settle.current = window.setTimeout(resetInline, ms + 60);
    }
  };
  useEffect(() => () => window.clearTimeout(settle.current), []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className={`sheet sheet--${variant}${open ? ' is-open' : ''}`} inert={!open} onKeyDown={onKeyDown}>
      <div ref={backdrop} className="sheet__backdrop" onClick={onClose} />
      <div ref={panel} className="sheet__panel" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        <div
          className="sheet__handle"
          aria-hidden="true"
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={(e) => onHandleUp(e, false)}
          onPointerCancel={(e) => onHandleUp(e, true)}
        >
          <div className="sheet__grip" />
        </div>
        <button type="button" className="icon-btn sheet__close" onClick={onClose} aria-label="Close">
          <CloseIcon />
        </button>
        {children}
      </div>
    </div>
  );
}
