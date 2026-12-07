import type { CSSProperties } from 'react';

export const FALLBACK_ACCENT = '#8A8F98';

export function accentStyle(accent: string | undefined): CSSProperties {
  return { '--accent': accent || FALLBACK_ACCENT } as CSSProperties;
}

export function JournalChip({ abbrev, accent }: { abbrev: string; accent?: string }) {
  return (
    <span className="journal-chip" style={accentStyle(accent)}>
      {abbrev}
    </span>
  );
}
