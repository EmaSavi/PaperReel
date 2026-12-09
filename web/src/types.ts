/** Static JSON contract, see docs/data-format.md (v1). */
export interface JournalInfo {
  id: string;
  name: string;
  abbrev: string;
  publisher: string;
  accent: string;
  default?: boolean;
  /** Kept longer than the index retention_days (low-volume journals). */
  archive_days?: number;
}

export interface DayEntry {
  date: string; // YYYY-MM-DD (UTC)
  file: string; // relative to the data base URL
  count: number;
  updated_at: string;
  /** Optional, forward-compatible: journal ids present that day. */
  journals?: string[];
}

export interface FeedIndex {
  version: number;
  generated_at: string;
  retention_days: number;
  journals: JournalInfo[];
  days: DayEntry[]; // newest first
}

export interface Paper {
  doi: string;
  title: string;
  journal: string;
  date: string;
  online_at: string;
  authors: string[];
  abstract: string | null;
  keywords: string[];
  topics: string[];
  toc_image_url: string | null;
  image_source: 'rss' | 'page' | 'pmc' | 'cdn' | null;
  url: string;
  type: 'article' | 'preprint';
  sources: string[];
  first_seen_at: string;
}
