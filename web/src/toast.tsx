import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export interface ToastInput {
  text: string;
  action?: { label: string; onClick: () => void };
  /** ms; default 2600 (4000 when there is an action). */
  duration?: number;
}

type Show = (t: ToastInput) => void;
const Ctx = createContext<Show>(() => {});
export const useToast = (): Show => useContext(Ctx);

interface Active extends ToastInput {
  id: number;
}

/** One toast at a time, bottom-centre above the safe area. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Active | null>(null);
  const [shown, setShown] = useState(false);
  const timer = useRef(0);
  const seq = useRef(0);

  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setShown(false);
  }, []);

  const show = useCallback<Show>(
    (t) => {
      window.clearTimeout(timer.current);
      setToast({ ...t, id: ++seq.current });
      setShown(true);
      timer.current = window.setTimeout(() => setShown(false), t.duration ?? (t.action ? 4000 : 2600));
    },
    [],
  );
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const value = useMemo(() => show, [show]);

  return (
    <Ctx.Provider value={value}>
      {children}
      <div className={`toast${shown ? ' is-shown' : ''}`} role="status" aria-live="polite" inert={!shown}>
        {toast && (
          <>
            <span className="toast__text">{toast.text}</span>
            {toast.action && (
              <button
                type="button"
                className="toast__action"
                onClick={() => {
                  toast.action!.onClick();
                  hide();
                }}
              >
                {toast.action.label}
              </button>
            )}
          </>
        )}
      </div>
    </Ctx.Provider>
  );
}
