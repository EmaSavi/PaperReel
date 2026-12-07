import { useMemo, useState } from 'react';
import { cardImage } from '../browserImage';
import { useTocImage } from '../hooks/useTocImage';
import type { PaperActions } from '../actions';
import { downloadText } from '../download';
import { toBibTeX, toRIS } from '../export';
import { formatAuthors, shortDate } from '../format';
import { matchesSavedQuery } from '../savedSearch';
import type { JournalInfo, Paper } from '../types';
import { savedList, userStore } from '../userdata';
import { useUserData } from '../hooks/useUserData';
import { useToast } from '../toast';
import { ArrowLeftIcon, DownloadIcon, SearchIcon, TrashIcon } from './Icons';
import { accentStyle } from './JournalChip';

interface Props {
  journals: ReadonlyMap<string, JournalInfo>;
  onBack: () => void;
  onOpen: (paper: Paper) => void;
  actions: PaperActions;
}

function Thumb({ paper, accent }: { paper: Paper; accent: string | undefined }) {
  const img = cardImage(paper);
  const toc = useTocImage(img.url, { proxy: img.proxy });
  const [loaded, setLoaded] = useState(false);
  return (
    <span className={`saved__thumb${img.light && loaded && !toc.failed ? ' saved__thumb--light' : ''}`} style={accentStyle(accent)}>
      {toc.src && !toc.failed && <img src={toc.src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false} onLoad={() => setLoaded(true)} onError={toc.onError} />}
    </span>
  );
}

export function SavedView({ journals, onBack, onOpen }: Props) {
  const user = useUserData();
  const toast = useToast();
  const store = userStore();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [abstracts, setAbstracts] = useState(true);

  const all = useMemo(() => savedList(user), [user]);
  const jname = (id: string) => journals.get(id)?.name ?? id;
  const shown = useMemo(() => all.filter((r) => matchesSavedQuery(r.paper, query, journals.get(r.paper.journal)?.name ?? '')), [all, query, journals]);
  const selectedCount = all.filter((r) => selected.has(r.paper.doi)).length;
  const now = new Date();

  const toggle = (doi: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (!n.delete(doi)) n.add(doi);
      return n;
    });

  const remove = (r: (typeof all)[number]) => {
    store.unsave(r.paper.doi);
    setSelected((s) => {
      const n = new Set(s);
      n.delete(r.paper.doi);
      return n;
    });
    toast({ text: 'Removed from saved', action: { label: 'Undo', onClick: () => store.save(r.paper, r.saved_at) } });
  };

  const exportAs = (kind: 'bib' | 'ris') => {
    const rows = selectedCount ? all.filter((r) => selected.has(r.paper.doi)) : all;
    if (!rows.length) return;
    const papers = rows.map((r) => r.paper);
    const opts = { journalName: jname, includeAbstract: abstracts };
    const date = new Date().toISOString().slice(0, 10);
    if (kind === 'bib') downloadText(`paperreels-saved-${date}.bib`, toBibTeX(papers, opts), 'application/x-bibtex');
    else downloadText(`paperreels-saved-${date}.ris`, toRIS(papers, opts), 'application/x-research-info-systems');
    toast({ text: `Exported ${papers.length} paper${papers.length === 1 ? '' : 's'} (.${kind})` });
  };

  return (
    <section className="saved" aria-label="Saved papers">
      <header className="saved__head">
        <button type="button" className="icon-btn icon-btn--glass" onClick={onBack} aria-label="Back to feed">
          <ArrowLeftIcon />
        </button>
        <h1 className="saved__title">
          Saved <span>{all.length}</span>
        </h1>
      </header>

      {all.length === 0 ? (
        <div className="saved__empty">
          <h2 className="state__title">Nothing saved yet</h2>
          <p className="state__text">Double-tap a card or press the bookmark to keep a paper here.</p>
          <button type="button" className="btn btn--primary" onClick={onBack}>
            Back to feed
          </button>
        </div>
      ) : (
        <>
          <div className="saved__tools">
            <label className="searchbox">
              <SearchIcon />
              <input type="search" value={query} placeholder="Search title, author, journal, DOI, keyword" aria-label="Search saved papers" onChange={(e) => setQuery(e.target.value)} />
            </label>
            <div className="saved__bar">
              <button type="button" className="linkbtn" onClick={() => setSelected(new Set(shown.map((r) => r.paper.doi)))}>
                Select all{query ? ' shown' : ''}
              </button>
              <button type="button" className="linkbtn" onClick={() => setSelected(new Set())} disabled={selectedCount === 0}>
                None
              </button>
              <span className="saved__count">{selectedCount ? `${selectedCount} selected` : `${shown.length} shown`}</span>
            </div>
            <div className="saved__export">
              <span className="saved__export-label">Export {selectedCount ? `selected (${selectedCount})` : `all (${all.length})`}</span>
              <button type="button" className="btn btn--sm" onClick={() => exportAs('bib')}>
                <DownloadIcon /> BibTeX
              </button>
              <button type="button" className="btn btn--sm" onClick={() => exportAs('ris')}>
                <DownloadIcon /> RIS
              </button>
              <label className="saved__check">
                <input type="checkbox" checked={abstracts} onChange={(e) => setAbstracts(e.target.checked)} /> Abstracts
              </label>
            </div>
          </div>

          <ul className="saved__list">
            {shown.map((r) => {
              const p = r.paper;
              const j = journals.get(p.journal);
              return (
                <li key={p.doi} className="saved__row">
                  <input type="checkbox" className="saved__sel" checked={selected.has(p.doi)} onChange={() => toggle(p.doi)} aria-label={`Select ${p.title}`} />
                  <button type="button" className="saved__main" onClick={() => onOpen(p)}>
                    <Thumb paper={p} accent={j?.accent} />
                    <span className="saved__text">
                      <span className="saved__rtitle">{p.title}</span>
                      <span className="saved__meta">
                        {j?.abbrev ?? p.journal} · {shortDate(p.date, now)}
                      </span>
                      {p.authors.length > 0 && <span className="saved__authors">{formatAuthors(p.authors)}</span>}
                    </span>
                  </button>
                  <button type="button" className="icon-btn saved__rm" aria-label={`Remove ${p.title} from saved`} onClick={() => remove(r)}>
                    <TrashIcon />
                  </button>
                </li>
              );
            })}
            {shown.length === 0 && <li className="saved__none">No saved paper matches “{query}”.</li>}
          </ul>
        </>
      )}
    </section>
  );
}
