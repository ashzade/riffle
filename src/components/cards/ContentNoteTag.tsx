import React from 'react';

/**
 * Quiet content-warning tag shown directly under a card's title/action row
 * and above its description. The stored value carries a "Content note: "
 * prefix (server/eligibility.ts); sighted readers see only the short
 * sentence-case label, while screen readers hear the full "Content note: …"
 * via the visually-hidden prefix. Non-interactive by design.
 */
import { stripContentNotePrefix } from '../../utils/contentNote';

export const ContentNoteTag: React.FC<{ contentNote: string; tone?: 'light' | 'dark' }> = ({
  contentNote,
  tone = 'light',
}) => {
  const label = stripContentNotePrefix(contentNote);
  if (!label) return null;
  const colorClass = tone === 'dark' ? 'text-[#CFE8D5]/80' : 'text-[#5B6B61]';
  return (
    <span className={`inline-flex max-w-full shrink-0 items-center gap-1.5 self-start font-sans text-[13px] leading-[1.35] ${colorClass}`}>
      <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="8" cy="8" r="6.5" />
        <path d="M8 7.2v3.3" strokeLinecap="round" />
        <circle cx="8" cy="5" r="0.6" fill="currentColor" stroke="none" />
      </svg>
      <span>
        <span className="sr-only">Content note: </span>
        {label}
      </span>
    </span>
  );
};
