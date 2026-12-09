import { useState } from 'react';
import { useAccount } from '../account';
import { useSyncStatus } from '../sync';
import type { DataClient } from '../data';
import { SORT_LABELS, archiveNote, summarizeFilters, toCustom, utcDateString, type Filters, type RangePreset, type SortMode } from '../filters';
import type { Availability } from '../hooks/useAvailableJournals';
import { useMatchCount } from '../hooks/useMatchCount';
import type { FeedIndex } from '../types';
import { DEFAULT_FEED_ID, seenCount, userStore, type FeedRecord, type UserData } from '../userdata';
import { CATEGORIES } from '../categories';
import { ChipsInput } from './ChipsInput';
import { accentStyle } from './JournalChip';
import { Sheet } from './Sheet';

interface Props {
  open: boolean;
  onClose: () => void;
  client: DataClient;
  index: FeedIndex | null;
  availability: Availability;
  filters: Filters;
  onChange: (f: Filters) => void;
  onReset: () => void;
  user: UserData;
  feeds: FeedRecord[];
  activeFeed: FeedRecord;
  dirty: boolean;
  onSaveChanges: () => void;
  onRevert: () => void;
  onSaveAsNew: (name: string) => void;
  onSelectFeed: (id: string) => void;
  onReshuffle: () => void;
  onOpenAccount: () => void;
}

const PRESETS: { id: RangePreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: 'custom', label: 'Custom' },
];
const SORTS: SortMode[] = ['newest', 'images', 'random'];

export function SettingsSheet(p: Props) {
  const { open, onClose, client, index, availability, filters, onChange, user, activeFeed, dirty } = p;
  const store = userStore();
  const journals = index?.journals ?? [];
  const toggle = (id: string) => onChange({ ...filters, journals: filters.journals.includes(id) ? filters.journals.filter((j) => j !== id) : [...filters.journals, id] });
  const toggleCategory = (id: string) => {
    const cur = filters.categories ?? [];
    onChange({ ...filters, categories: cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id] });
  };
  const today = utcDateString(new Date());
  const setRange = (range: RangePreset) => onChange(range === 'custom' ? toCustom(filters, new Date()) : { ...filters, range });
  const match = useMatchCount(client, index, filters, open);
  const names = new Map(journals.map((j) => [j.id, j.abbrev]));
  const summary = summarizeFilters(filters, (id) => names.get(id) ?? id);

  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const isDefaultFeed = activeFeed.id === DEFAULT_FEED_ID;
  const { account } = useAccount();
  const sync = useSyncStatus();

  const createFeed = () => {
    if (!newName.trim()) return;
    p.onSaveAsNew(newName);
    setNewName('');
    setNaming(false);
  };

  return (
    <Sheet open={open} onClose={onClose} label="Filters" variant="side">
      <div className="sheet__body">
        <h2 className="sheet__title sheet__title--sm">Filters</h2>

        <button type="button" className="acct-row" onClick={p.onOpenAccount}>
          <span className="acct-row__label">Account</span>
          <span className={`acct-row__value${account?.user.has_password === false ? ' is-warn' : ''}`}>
            {account ? (account.user.has_password === false ? 'Set a password' : `${account.user.name}${sync.phase === 'offline' ? ' · offline' : ''}`) : 'Sign in to sync'}
          </span>
          <span aria-hidden="true">›</span>
        </button>

        <div className="feedstate">
          <div className="feedstate__row">
            <span className="feedstate__name">{activeFeed.name}</span>
            <span className={`feedstate__badge${dirty ? ' is-dirty' : ''}`}>{isDefaultFeed ? 'Auto-saved' : dirty ? 'Unsaved changes' : 'Saved'}</span>
          </div>
          {dirty && !isDefaultFeed && (
            <div className="feedstate__actions">
              <button type="button" className="btn btn--sm btn--primary" onClick={p.onSaveChanges}>
                Save changes
              </button>
              <button type="button" className="btn btn--sm" onClick={p.onRevert}>
                Revert
              </button>
            </div>
          )}
          {!naming ? (
            <button type="button" className="linkbtn" onClick={() => setNaming(true)}>
              {isDefaultFeed ? 'Save these filters as a feed…' : 'Save as a new feed…'}
            </button>
          ) : (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                createFeed();
              }}
            >
              <input className="text-input" autoFocus value={newName} maxLength={40} placeholder="Feed name, e.g. Photoredox" aria-label="Feed name" onChange={(e) => setNewName(e.target.value)} />
              <button type="submit" className="btn btn--sm btn--primary" disabled={!newName.trim()}>
                Save
              </button>
              <button type="button" className="btn btn--sm" onClick={() => setNaming(false)}>
                Cancel
              </button>
            </form>
          )}
        </div>

        <h3 className="sheet__label">Keywords to include</h3>
        <ChipsInput label="Keywords to include" tone="include" values={filters.include} onChange={(include) => onChange({ ...filters, include })} placeholder="photoredox*, C–H activation…" />
        <h3 className="sheet__label">Keywords to exclude</h3>
        <ChipsInput label="Keywords to exclude" tone="exclude" values={filters.exclude} onChange={(exclude) => onChange({ ...filters, exclude })} placeholder="review, perspective…" />
        <p className="sheet__hint">Any included term matches (OR). Searches title, abstract, keywords and topics. Dashes and spaces are interchangeable; end a term with * for a wildcard (enantio*).</p>

        <h3 className="sheet__label">Authors &amp; groups to follow</h3>
        <ChipsInput label="Authors to follow" values={filters.authors} onChange={(authors) => onChange({ ...filters, authors })} placeholder="J. Q. Smith, Jane Smith…" />
        <p className="sheet__hint">Matches last name + first initial anywhere in the author list.</p>

        <h3 className="sheet__label">Categories</h3>
        <div className="chip-grid" role="group" aria-label="Categories">
          {CATEGORIES.map((c) => {
            const on = (filters.categories ?? []).includes(c.id);
            return (
              <button key={c.id} type="button" className={`jchip${on ? ' is-on' : ''}`} style={accentStyle(c.color)} aria-pressed={on} onClick={() => toggleCategory(c.id)}>
                <span className="jchip__dot" />
                <span className="jchip__name">{c.label}</span>
              </button>
            );
          })}
        </div>
        <p className="sheet__hint">Assigned automatically from title, abstract and keywords; a paper can be in several. Any selected category matches; none selected shows everything.</p>

        <label className="switch-row">
          <span>Only with graphical abstract</span>
          <input type="checkbox" className="switch" checked={filters.onlyImages} onChange={(e) => onChange({ ...filters, onlyImages: e.target.checked })} />
        </label>

        <h3 className="sheet__label">Journals</h3>
        <div className="chip-grid" role="group" aria-label="Journals">
          {journals.map((j) => {
            const has = availability.ids.has(j.id);
            const on = filters.journals.includes(j.id);
            const disabled = !has && !on;
            return (
              <button key={j.id} type="button" className={`jchip${on ? ' is-on' : ''}`} style={accentStyle(j.accent)} aria-pressed={on} disabled={disabled} title={j.name} onClick={() => toggle(j.id)}>
                <span className="jchip__dot" />
                <span className="jchip__name">{j.abbrev}</span>
                {disabled && !availability.pending && <span className="jchip__soon">coming soon</span>}
              </button>
            );
          })}
        </div>
        <p className="sheet__hint">{availability.pending ? 'Checking which journals have papers…' : 'None selected shows the default journals (ChemRxiv and generalists are opt-in).'}</p>

        <h3 className="sheet__label">Online date</h3>
        <div className="segmented" role="group" aria-label="Date range">
          {PRESETS.map((r) => (
            <button key={r.id} type="button" className={filters.range === r.id ? 'is-on' : ''} aria-pressed={filters.range === r.id} onClick={() => setRange(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
        {filters.range === 'custom' && (
          <div className="date-row">
            <label>
              <span>From</span>
              <input type="date" max={filters.to ?? today} value={filters.from ?? ''} onChange={(e) => onChange({ ...filters, from: e.target.value || null })} />
            </label>
            <label>
              <span>To</span>
              <input type="date" min={filters.from ?? undefined} max={today} value={filters.to ?? ''} onChange={(e) => onChange({ ...filters, to: e.target.value || null })} />
            </label>
          </div>
        )}
        {filters.range === 'custom' && archiveNote(index) && <p className="sheet__hint">{archiveNote(index)}</p>}

        <h3 className="sheet__label">Sort</h3>
        <div className="segmented segmented--3" role="group" aria-label="Sort">
          {SORTS.map((s) => (
            <button key={s} type="button" className={filters.sort === s ? 'is-on' : ''} aria-pressed={filters.sort === s} onClick={() => onChange({ ...filters, sort: s })}>
              {SORT_LABELS[s]}
            </button>
          ))}
        </div>
        {filters.sort === 'random' && (
          <button type="button" className="linkbtn" onClick={p.onReshuffle}>
            Reshuffle
          </button>
        )}

        <div className="summary" aria-live="polite">
          <div className="summary__chips">
            {summary.map((s) => (
              <span key={s}>{s}</span>
            ))}
          </div>
          <p className="summary__count">
            {match.pending ? 'Counting…' : `${match.count} of ${match.total} papers match`}
            {!match.pending && ` (newest ${match.days} day${match.days === 1 ? '' : 's'}${match.truncated ? ', more not counted' : ''})`}
          </p>
        </div>

        <h3 className="sheet__label">Seen papers</h3>
        <label className="switch-row">
          <span>Hide seen papers</span>
          <input type="checkbox" className="switch" checked={user.settings.hide_seen} onChange={(e) => store.setHideSeen(e.target.checked)} />
        </label>
        <p className="sheet__hint">Applied when the feed is built (open, filter change, refresh), never while you scroll.</p>
        <div className="seen-row">
          <span>{seenCount(user)} seen</span>
          {!confirmReset ? (
            <button type="button" className="btn btn--sm" disabled={seenCount(user) === 0} onClick={() => setConfirmReset(true)}>
              Reset seen history
            </button>
          ) : (
            <span className="seen-row__confirm">
              Reset {seenCount(user)} seen papers?
              <button
                type="button"
                className="btn btn--sm btn--danger"
                onClick={() => {
                  store.resetSeen();
                  setConfirmReset(false);
                }}
              >
                Reset
              </button>
              <button type="button" className="btn btn--sm" onClick={() => setConfirmReset(false)}>
                Cancel
              </button>
            </span>
          )}
        </div>

        {p.feeds.length > 1 && (
          <>
            <h3 className="sheet__label">Your feeds</h3>
            <ul className="feedlist">
              {p.feeds.map((f) => (
                <li key={f.id} className={f.id === activeFeed.id ? 'is-active' : ''}>
                  {renaming?.id === f.id ? (
                    <form
                      className="inline-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        store.updateFeed(f.id, { name: renaming.name });
                        setRenaming(null);
                      }}
                    >
                      <input className="text-input" autoFocus value={renaming.name} maxLength={40} aria-label="Feed name" onChange={(e) => setRenaming({ id: f.id, name: e.target.value })} />
                      <button type="submit" className="btn btn--sm btn--primary">
                        OK
                      </button>
                    </form>
                  ) : (
                    <>
                      <button type="button" className="feedlist__name" onClick={() => p.onSelectFeed(f.id)}>
                        {f.name}
                      </button>
                      <span className="feedlist__tools">
                        {f.id !== DEFAULT_FEED_ID && (
                          <button type="button" className="linkbtn" onClick={() => setRenaming({ id: f.id, name: f.name })}>
                            Rename
                          </button>
                        )}
                        <button type="button" className="linkbtn" onClick={() => store.duplicateFeed(f.id)}>
                          Duplicate
                        </button>
                        {f.id !== DEFAULT_FEED_ID && (
                          <button type="button" className="linkbtn linkbtn--danger" onClick={() => store.deleteFeed(f.id)}>
                            Delete
                          </button>
                        )}
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}

        <div className="sheet__footer">
          <button type="button" className="btn" onClick={p.onReset}>
            Reset filters
          </button>
          <button type="button" className="btn btn--primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Sheet>
  );
}
