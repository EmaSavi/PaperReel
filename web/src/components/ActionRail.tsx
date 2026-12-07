import type { PaperActions } from '../actions';
import type { Paper } from '../types';
import { BookmarkIcon, CopyIcon, EyeOffIcon, ShareIcon } from './Icons';

interface Props {
  paper: Paper;
  saved: boolean;
  actions: PaperActions;
  onDismiss: (paper: Paper) => void;
  className?: string;
}

/** Vertical quick actions. In the card on mobile; beside the column on desktop (App renders that one). */
export function ActionRail({ paper, saved, actions, onDismiss, className = '' }: Props) {
  return (
    <div className={`rail ${className}`} role="group" aria-label="Paper actions">
      <button type="button" className={`rail__btn${saved ? ' is-saved' : ''}`} aria-pressed={saved} aria-label={saved ? 'Remove from saved' : 'Save'} title="Save (S)" onClick={() => actions.toggleSave(paper)}>
        <BookmarkIcon filled={saved} />
      </button>
      <button type="button" className="rail__btn" aria-label="Not interested" title="Not interested (X)" onClick={() => onDismiss(paper)}>
        <EyeOffIcon />
      </button>
      <button type="button" className="rail__btn" aria-label="Share" title="Share" onClick={() => actions.share(paper)}>
        <ShareIcon />
      </button>
      <button type="button" className="rail__btn" aria-label="Copy DOI" title="Copy DOI (C)" onClick={() => actions.copyDoi(paper)}>
        <CopyIcon />
      </button>
    </div>
  );
}
