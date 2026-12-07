import { useEffect, useRef } from 'react';
import type { FeedRecord } from '../userdata';

interface Props {
  feeds: FeedRecord[];
  activeId: string;
  /** Active feed has unsaved filter edits. */
  dirty: boolean;
  /** Auto-hidden while scrolling down. */
  hidden: boolean;
  onSelect: (id: string) => void;
}

/** "Following / For You"-style row of saved feeds under the header. */
export function FeedChips({ feeds, activeId, dirty, hidden, onSelect }: Props) {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    active.current?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' });
  }, [activeId]);
  return (
    <div className={`feedchips${hidden ? ' is-hidden' : ''}`} role="tablist" aria-label="Feeds" inert={hidden}>
      {feeds.map((f) => {
        const on = f.id === activeId;
        return (
          <button key={f.id} ref={on ? active : undefined} type="button" role="tab" aria-selected={on} className={`feedchip${on ? ' is-on' : ''}`} onClick={() => onSelect(f.id)}>
            {f.name}
            {on && dirty && <span className="feedchip__dot" aria-label="unsaved changes" />}
          </button>
        );
      })}
    </div>
  );
}
