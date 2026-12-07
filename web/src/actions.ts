import type { Paper } from './types';

/** Paper actions shared by the feed, abstract sheet and saved view (stable object, created once in App). */
export interface PaperActions {
  /** Double-tap / explicit save: never unsaves. */
  save(paper: Paper): void;
  /** Bookmark button / S key. */
  toggleSave(paper: Paper): void;
  share(paper: Paper): void;
  copyDoi(paper: Paper): void;
}
