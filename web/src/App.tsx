import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PaperActions } from './actions';
import { AccountSheet } from './components/AccountSheet';
import { PullIndicator, type PullHandle } from './components/PullIndicator';
import { usePasswordPrompt } from './passwordPrompt';
import { registerServiceWorker } from './pwa';
import { syncController } from './sync';
import { AbstractSheet } from './components/AbstractSheet';
import { ActionRail } from './components/ActionRail';
import { Feed, type FeedHandle } from './components/Feed';
import { FeedChips } from './components/FeedChips';
import { SkeletonCard, StateCard } from './components/Card';
import { BookmarkIcon, ChevronDownIcon, ChevronUpIcon, SlidersIcon } from './components/Icons';
import { SavedView } from './components/SavedView';
import { SettingsSheet } from './components/SettingsSheet';
import { dataClient } from './data';
import { copyText } from './download';
import { DEFAULT_FILTERS, filtersKey, isDefaultFilters, type Filters } from './filters';
import { useAvailableJournals } from './hooks/useAvailableJournals';
import { useUserData } from './hooks/useUserData';
import { leaveSaved, navigate, useRoute } from './router';
import { ToastProvider, useToast } from './toast';
import type { FeedIndex, Paper } from './types';
import { DEFAULT_FEED_ID, activeFeed as getActiveFeed, hiddenDois, isSaved, liveFeeds, savedList, userStore } from './userdata';

const client = dataClient;
const store = userStore();
const newSeed = () => (Math.random() * 2 ** 32) >>> 0;

export function App() {
  return (
    <ToastProvider>
      <AppInner />
    </ToastProvider>
  );
}

function AppInner() {
  const toast = useToast();
  const route = useRoute();
  const user = useUserData();
  const [index, setIndex] = useState<FeedIndex | null>(null);
  const [indexError, setIndexError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [nonce, setNonce] = useState(0); // bumps on refresh: rebuilds the feed
  const [seed, setSeed] = useState(newSeed);
  const [draft, setDraft] = useState<{ feedId: string; filters: Filters } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const ptr = useRef<PullHandle>(null);
  const [abstractOpen, setAbstractOpen] = useState(false);
  const [abstractPaper, setAbstractPaper] = useState<Paper | null>(null);
  const [chipsHidden, setChipsHidden] = useState(false);
  const [position, setPosition] = useState<{ index: number; total: number; paper: Paper | null }>({ index: 0, total: 0, paper: null });
  const feed = useRef<FeedHandle>(null);

  const feeds = useMemo(() => liveFeeds(user), [user]);
  const activeFeed = getActiveFeed(user);
  const dirty = !!draft && draft.feedId === activeFeed.id && filtersKey(draft.filters) !== filtersKey(activeFeed.filters);
  const filters = draft && draft.feedId === activeFeed.id ? draft.filters : activeFeed.filters;
  const hideSeen = user.settings.hide_seen;
  const savedSet = useMemo(() => new Set(savedList(user).map((r) => r.paper.doi)), [user]);

  // Seen + dismissed are snapshotted only when the feed is (re)built.
  const buildKey = `${activeFeed.id}|${filtersKey(filters)}|${hideSeen}|${nonce}|${filters.sort === 'random' ? seed : ''}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hidden = useMemo(() => hiddenDois(store.getState(), hideSeen), [buildKey]);

  useEffect(() => {
    let alive = true;
    setIndexError(false);
    client.loadIndex().then(
      (i) => {
        if (alive) setIndex(i);
        ptr.current?.done();
      },
      () => {
        if (alive) setIndexError(true);
        ptr.current?.done();
      },
    );
    return () => {
      alive = false;
    };
  }, [attempt]);

  const availability = useAvailableJournals(client, index, settingsOpen);
  const journals = useMemo(() => new Map((index?.journals ?? []).map((j) => [j.id, j])), [index]);

  // ---- filters / feeds ----------------------------------------------------
  const setFilters = useCallback((f: Filters) => {
    const af = getActiveFeed(store.getState());
    if (af.id === DEFAULT_FEED_ID) {
      store.updateFeed(af.id, { filters: f }); // the default feed auto-saves
      setDraft(null);
    } else setDraft(filtersKey(f) === filtersKey(af.filters) ? null : { feedId: af.id, filters: f });
  }, []);
  const saveChanges = useCallback(() => {
    if (!draft) return;
    store.updateFeed(draft.feedId, { filters: draft.filters });
    setDraft(null);
    toast({ text: 'Feed saved' });
  }, [draft, toast]);
  const saveAsNew = useCallback(
    (name: string) => {
      const from = getActiveFeed(store.getState());
      store.createFeed(name, filters);
      if (from.id === DEFAULT_FEED_ID) store.updateFeed(DEFAULT_FEED_ID, { filters: { ...DEFAULT_FILTERS } }); // "All" stays unfiltered
      setDraft(null);
      toast({ text: `Feed “${name.trim()}” saved` });
    },
    [filters, toast],
  );
  const selectFeed = useCallback((id: string) => {
    store.setActiveFeed(id);
    setChipsHidden(false);
  }, []);

  const refresh = useCallback(() => {
    client.clear();
    setIndex(null);
    setNonce((n) => n + 1);
    setAttempt((a) => a + 1);
    ptr.current?.spin();
  }, []);

  // Sync: app start, visibility, 3 s after local changes, every 5 min, on sign-in (see sync.ts). Updates and PWA.
  useEffect(() => syncController().attach(), []);
  useEffect(
    () =>
      registerServiceWorker((apply) =>
        toast({ text: 'Update available', action: { label: 'Reload', onClick: apply }, duration: 30000 }),
      ),
    [toast],
  );

  // ---- paper actions ------------------------------------------------------
  const actions = useMemo<PaperActions>(() => {
    const saveWithToast = (p: Paper) => {
      store.save(p);
      toast({ text: 'Saved', action: { label: 'View', onClick: () => navigate('saved') } });
    };
    return {
      save(p) {
        if (!isSaved(store.getState(), p.doi)) saveWithToast(p);
      },
      toggleSave(p) {
        const rec = store.getState().saved[p.doi];
        if (rec && !rec.deleted) {
          store.unsave(p.doi);
          toast({ text: 'Removed from saved', action: { label: 'Undo', onClick: () => store.save(p, rec.saved_at) } });
        } else saveWithToast(p);
      },
      async share(p) {
        const url = `https://doi.org/${p.doi}`;
        if (typeof navigator.share === 'function') {
          try {
            await navigator.share({ title: p.title, url });
            return;
          } catch (e) {
            if ((e as Error).name === 'AbortError') return;
          }
        }
        toast({ text: (await copyText(url)) ? 'Link copied' : "Couldn't copy the link" });
      },
      async copyDoi(p) {
        toast({ text: (await copyText(p.doi)) ? 'DOI copied' : "Couldn't copy the DOI" });
      },
    };
  }, [toast]);

  const onDismissed = useCallback(
    (p: Paper) => {
      store.dismiss(p.doi);
      toast({
        text: 'Not interested',
        action: {
          label: 'Undo',
          onClick: () => {
            store.undismiss(p.doi);
            feed.current?.restore(p.doi);
          },
        },
        duration: 4000,
      });
    },
    [toast],
  );
  const dismissCurrent = useCallback(() => feed.current?.dismissCurrent(), []);
  const onSeen = useCallback((doi: string) => store.markSeen(doi), []);

  const openAbstract = useCallback((p: Paper) => {
    setAbstractPaper(p);
    setAbstractOpen(true);
  }, []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const openAccount = useCallback(() => {
    setSettingsOpen(false);
    setAccountOpen(true);
  }, []);
  const closeAccount = useCallback(() => setAccountOpen(false), []);
  usePasswordPrompt(openAccount);
  const closeAbstract = useCallback(() => setAbstractOpen(false), []);

  // Keyboard: arrows / j,k move; S save; X not interested; C copy DOI; O open DOI; Space/Enter abstract; Esc closes.
  const stateRef = useRef({ settingsOpen, accountOpen, abstractOpen, route, paper: position.paper });
  stateRef.current = { settingsOpen, accountOpen, abstractOpen, route, paper: position.paper };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const s = stateRef.current;
      if (e.key === 'Escape') {
        if (s.accountOpen) setAccountOpen(false);
        else if (s.settingsOpen) setSettingsOpen(false);
        else if (s.abstractOpen) setAbstractOpen(false);
        else if (s.route === 'saved') leaveSaved();
        else return;
        e.preventDefault();
        return;
      }
      if (s.settingsOpen || s.accountOpen || s.abstractOpen || s.route !== 'feed') return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input,textarea,select,[contenteditable="true"]')) return;
      const onControl = !!t?.closest('button,a');
      switch (e.key) {
        case 'ArrowDown':
        case 'PageDown':
        case 'j':
          feed.current?.step(1);
          break;
        case 'ArrowUp':
        case 'PageUp':
        case 'k':
          feed.current?.step(-1);
          break;
        case 'o':
          if (s.paper) window.open(`https://doi.org/${s.paper.doi}`, '_blank', 'noopener,noreferrer');
          break;
        case 's':
          if (s.paper) actions.toggleSave(s.paper);
          break;
        case 'x':
          feed.current?.dismissCurrent();
          break;
        case 'c':
          if (s.paper) void actions.copyDoi(s.paper);
          break;
        case ' ':
        case 'Enter':
          if (onControl) return; // let the focused button/link activate natively
          if (s.paper) openAbstract(s.paper);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openAbstract, actions]);

  // Feed-chip row auto-hides when moving down the feed, returns on the way back up.
  const lastIndex = useRef(0);
  const onPosition = useCallback((p: { index: number; total: number; paper: Paper | null }) => {
    setPosition(p);
    if (p.index === 0 || p.index < lastIndex.current) setChipsHidden(false);
    else if (p.index > lastIndex.current) setChipsHidden(true);
    lastIndex.current = p.index;
  }, []);

  const modalOpen = settingsOpen || abstractOpen || accountOpen;
  useEffect(() => {
    document.documentElement.toggleAttribute('data-modal', modalOpen);
  }, [modalOpen]);
  const showChips = feeds.length > 1;
  const inFeed = route === 'feed';

  return (
    <>
      <div className={`stage${showChips ? ' stage--chips' : ''}`}>
        <div className="feedwrap" inert={!inFeed}>
          {indexError ? (
            <div className="feed">
              <StateCard title="Couldn't load papers" text="Check your connection and try again." actions={[{ label: 'Retry', onClick: () => setAttempt((a) => a + 1), primary: true }]} />
            </div>
          ) : !index ? (
            <div className="feed">
              <SkeletonCard />
            </div>
          ) : (
            <Feed
              key={buildKey}
              ref={feed}
              client={client}
              index={index}
              filters={filters}
              hidden={hidden}
              seed={seed}
              active={inFeed}
              saved={savedSet}
              actions={actions}
              onDismissed={onDismissed}
              onSeen={onSeen}
              onRefresh={refresh}
              pull={ptr}
              onOpenAbstract={openAbstract}
              onOpenSettings={openSettings}
              onPosition={onPosition}
            />
          )}
        </div>

        <PullIndicator ref={ptr} />

        <header className="topbar" inert={!inFeed}>
          <span className="brand">PaperReels</span>
          <div className="topbar__tools">
            <button type="button" className="icon-btn icon-btn--glass topbar__btn" onClick={() => navigate('saved')} aria-label="Saved papers">
              <BookmarkIcon size={20} />
              {savedSet.size > 0 && <span className="topbar__dot topbar__dot--count" />}
            </button>
            <button type="button" className="icon-btn icon-btn--glass topbar__btn" onClick={openSettings} aria-label="Filters" aria-haspopup="dialog">
              <SlidersIcon />
              {(!isDefaultFilters(filters) || dirty) && <span className="topbar__dot" />}
            </button>
          </div>
        </header>
        {showChips && inFeed && <FeedChips feeds={feeds} activeId={activeFeed.id} dirty={dirty} hidden={chipsHidden && !modalOpen} onSelect={selectFeed} />}

        {route === 'saved' && <SavedView journals={journals} onBack={leaveSaved} onOpen={openAbstract} actions={actions} />}
      </div>

      <nav className="sidenav" aria-label="Navigate papers" hidden={modalOpen || !inFeed}>
        <button type="button" className="icon-btn icon-btn--glass" onClick={() => feed.current?.step(-1)} disabled={position.index <= 0} aria-label="Previous paper">
          <ChevronUpIcon />
        </button>
        <button type="button" className="icon-btn icon-btn--glass" onClick={() => feed.current?.step(1)} disabled={position.total === 0} aria-label="Next paper">
          <ChevronDownIcon />
        </button>
      </nav>
      {position.paper && inFeed && !modalOpen && <ActionRail className="rail--side" paper={position.paper} saved={savedSet.has(position.paper.doi)} actions={actions} onDismiss={dismissCurrent} />}

      <AbstractSheet open={abstractOpen} paper={abstractPaper} journal={abstractPaper ? journals.get(abstractPaper.journal) : undefined} saved={abstractPaper ? savedSet.has(abstractPaper.doi) : false} actions={actions} onClose={closeAbstract} />
      <SettingsSheet
        open={settingsOpen}
        onClose={closeSettings}
        client={client}
        index={index}
        availability={availability}
        filters={filters}
        onChange={setFilters}
        onReset={() => setFilters({ ...DEFAULT_FILTERS })}
        user={user}
        feeds={feeds}
        activeFeed={activeFeed}
        dirty={dirty}
        onSaveChanges={saveChanges}
        onRevert={() => setDraft(null)}
        onSaveAsNew={saveAsNew}
        onSelectFeed={selectFeed}
        onReshuffle={() => setSeed(newSeed())}
        onOpenAccount={openAccount}
      />
      <AccountSheet open={accountOpen} onClose={closeAccount} />
    </>
  );
}
