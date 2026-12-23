import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, X } from 'lucide-react';
import { SavedTopicMeta } from '../services/bookmarkService';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { NARRATIVE_GROUPS, TOPIC_PICKER_SHORT_LABELS } from '../data/curationConfig';
import type { NarrativeGroup } from '../data/curationConfig';

interface SavedDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Saved topics, newest first. */
  entries: SavedTopicMeta[];
  onJump: (topicId: string, title: string) => void;
  onRemove: (topicId: string) => void;
  /** e07s02: focus returns here on close — the saved-topics trigger in App. */
  restoreFocusTo?: () => HTMLElement | null;
  /** e12s05: the reader's current topic filter (empty = unfiltered / show all).
   *  Rendered as a concise summary in the gated footer bar. */
  topicGroups?: readonly NarrativeGroup[];
  /** e12s05: show the "Your topics" footer bar — the FF_TOPIC_ONBOARDING gate.
   *  Default false, so callers that don't opt in (and existing tests) are
   *  unaffected. */
  showTopicSection?: boolean;
  /** e12s05: opens the topic editor from the "Your topics" footer bar. */
  onEditTopics?: () => void;
}

/**
 * V1 "Saved on This Device" drawer (docs/v2/phase_5 task 3).
 *
 * A quiet full-height drawer (mobile) / right slide-over (desktop) listing
 * this device's saved topics. Deliberately minimal — no folders, tags, search,
 * or export (the V1 scope guardrail). Each row is a flat hairline-divided item:
 * category kicker, title, and a filled bookmark toggle to remove it.
 */
export const SavedDrawer: React.FC<SavedDrawerProps> = ({ open, onClose, entries, onJump, onRemove, restoreFocusTo, topicGroups = [], showTopicSection = false, onEditTopics }) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // e07s02: the drawer portals to document.body so the whole app root can go
  // inert behind it (the drawer used to render inside <main>, where inerting
  // the background would have swallowed the drawer itself). The honest
  // landing spot is the visible close button, not the first DOM focusable —
  // the invisible scrim button.
  useFocusTrap(containerRef, {
    active: open,
    getBackground: () => document.getElementById('root'),
    restoreFocusTo,
    initialFocus: () => closeRef.current,
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const topicsSummary =
    topicGroups.length === 0
      ? `All ${NARRATIVE_GROUPS.length}`
      : topicGroups.length === 1
        ? TOPIC_PICKER_SHORT_LABELS[topicGroups[0]]
        : `${topicGroups.length} of ${NARRATIVE_GROUPS.length}`;

  return createPortal(
    <div
      ref={containerRef}
      className="fixed inset-0 z-[80]" role="dialog" aria-modal="true" aria-label="Saved topics"
    >
      {/* Scrim */}
      <button
        type="button"
        aria-label="Close saved topics"
        onClick={onClose}
        className="absolute inset-0 w-full h-full bg-[#10231A]/30 backdrop-blur-[2px] cursor-default"
      />

      {/* Panel: full-height drawer on mobile, right slide-over on desktop */}
      <div className="absolute inset-0 md:left-auto md:right-0 md:w-[420px] h-full bg-[#F7F5EE] md:border-l md:border-[#10231A]/10 md:shadow-[-16px_0_60px_rgba(16,35,26,0.16)] flex flex-col riffle-drawer-enter riffle-motion">
        {/* Header */}
        <div className="shrink-0 px-6 pt-5 pb-3 flex items-center justify-between gap-4">
          <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-[#18623D]">
            Bookmarks
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="h-11 w-11 rounded-full border border-[#10231A]/15 flex items-center justify-center text-[#10231A] hover:bg-[#10231A]/[0.05] transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
          >
            <X className="w-[18px] h-[18px]" strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-6 flex flex-col">
          {entries.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center pb-10 px-4">
              <div className="w-14 h-14 rounded-full bg-[#CFE8D5]/55 flex items-center justify-center">
                <Bookmark className="w-5 h-5 text-[#18623D]" strokeWidth={1.75} />
              </div>
              <p className="mt-5 font-display text-[22px] font-semibold tracking-[-0.015em] text-[#10231A] leading-tight">
                Nothing saved yet
              </p>
              <p className="mt-2.5 text-[14px] leading-relaxed text-[#5B6B61] max-w-[290px]">
                Tap <strong className="font-semibold text-[#10231A]">Save</strong> on any story to keep it here.
                <br />
                Stays on this device. No account needed.
              </p>
            </div>
          ) : (
            <>
              <ul className="flex flex-col mt-1">
                {entries.map((entry) => (
                  <li
                    key={entry.topicId}
                    className="border-b border-[#10231A]/10 flex items-center gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => onJump(entry.topicId, entry.title)}
                      className="flex-1 min-w-0 py-4 text-left cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
                      aria-label={`Open saved topic: ${entry.title}`}
                    >
                      <div className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-[#5B6B61] truncate">
                        {(entry.category || 'Saved').replace(/_/g, ' ')}
                      </div>
                      <div className="mt-1 font-display text-[20px] font-semibold leading-snug tracking-[-0.01em] text-[#10231A] truncate">
                        {entry.title}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemove(entry.topicId)}
                      aria-label={`Remove ${entry.title} from saved topics`}
                      title="Remove from saved"
                      className="h-11 w-11 -mr-2.5 rounded-full flex items-center justify-center shrink-0 text-[#18623D] hover:bg-[#10231A]/[0.05] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-1"
                    >
                      <Bookmark className="w-[18px] h-[18px] fill-current" />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-4 pb-6 text-[13px] leading-snug text-[#5B6B61]">
                Saved on this device only.
              </p>
            </>
          )}
        </div>

        {/* e12s05: gated "Your topics" footer bar — the discoverable entry to the
            topic editor (top-chrome icon → drawer → Edit). Data-driven from the
            live filter; hidden entirely when the flag is off. */}
        {showTopicSection && (
          <footer
            className="shrink-0 border-t border-[#10231A]/10 px-6 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-4"
            aria-label="Your topics"
          >
            <p className="text-[14px] leading-snug text-[#10231A] truncate min-w-0">
              <span className="font-medium">Your topics</span>
              <span className="text-[#5B6B61]" aria-hidden="true"> · </span>
              <span className="text-[#5B6B61]">{topicsSummary}</span>
            </p>
            <button
              type="button"
              onClick={onEditTopics}
              className="h-11 min-h-[44px] px-2 -mr-2 cursor-pointer font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-[#18623D] hover:text-[#134C2F] transition-colors shrink-0 flex items-center whitespace-nowrap rounded-lg focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            >
              Edit
            </button>
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
};
