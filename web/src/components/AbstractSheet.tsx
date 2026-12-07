import type { PaperActions } from '../actions';
import { relativeDate } from '../format';
import type { JournalInfo, Paper } from '../types';
import { BookmarkIcon, CopyIcon, ExternalIcon, ShareIcon } from './Icons';
import { JournalChip } from './JournalChip';
import { Sheet } from './Sheet';

interface Props {
  open: boolean;
  paper: Paper | null;
  journal: JournalInfo | undefined;
  saved: boolean;
  actions: PaperActions;
  onClose: () => void;
}

export function AbstractSheet({ open, paper, journal, saved, actions, onClose }: Props) {
  const paragraphs = paper?.abstract?.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean) ?? [];
  return (
    <Sheet open={open} onClose={onClose} label="Paper details" variant="bottom">
      {paper && (
        <div className="sheet__body">
          <div className="card__meta">
            <JournalChip abbrev={journal?.abbrev ?? paper.journal} accent={journal?.accent} />
            <time className="card__date" dateTime={paper.date}>
              {relativeDate(paper.date, new Date())}
            </time>
          </div>
          <h2 className="sheet__title">{paper.title}</h2>
          <div className="sheet__actions">
            <button type="button" className={`btn btn--sm${saved ? ' is-on' : ''}`} aria-pressed={saved} onClick={() => actions.toggleSave(paper)}>
              <BookmarkIcon filled={saved} size={16} /> {saved ? 'Saved' : 'Save'}
            </button>
            <button type="button" className="btn btn--sm" onClick={() => actions.share(paper)}>
              <ShareIcon /> Share
            </button>
            <button type="button" className="btn btn--sm" onClick={() => actions.copyDoi(paper)}>
              <CopyIcon /> Copy DOI
            </button>
          </div>
          <h3 className="sheet__label">Abstract</h3>
          {paragraphs.length ? paragraphs.map((t, i) => <p key={i} className="sheet__text">{t}</p>) : <p className="sheet__text sheet__text--muted">Abstract not available.</p>}
          {paper.authors.length > 0 && (
            <>
              <h3 className="sheet__label">Authors</h3>
              <p className="sheet__text sheet__text--small">{paper.authors.join(', ')}</p>
            </>
          )}
          <h3 className="sheet__label">DOI</h3>
          <p className="sheet__text sheet__text--small sheet__doi">{paper.doi}</p>
          <a className="btn btn--primary btn--block" href={`https://doi.org/${paper.doi}`} target="_blank" rel="noopener noreferrer">
            Open article <ExternalIcon />
          </a>
        </div>
      )}
    </Sheet>
  );
}
