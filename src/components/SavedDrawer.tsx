import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, X, Trash2, ArrowRight } from 'lucide-react';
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
   *  Rendered as chips (or an "All N topics" line) in the gated section. */
  topicGroups?: readonly NarrativeGroup[];
  /** e12s05: show the "Your topics" section — the FF_TOPIC_ONBOARDING gate.
   *  Default false, so callers that don't opt in (and existing tests) are
   *  unaffected. */
  showTopicSection?: boolean;
  /** e12s05: opens the topic editor from the "Your topics" section. */
  onEditTopics?: () => void;
}

/**
 * V1 "Saved on This Device" drawer (docs/v2/phase_5 task 3).
 *
 * A quiet slide-over (desktop) / bottom sheet (mobile) listing this device's
 * saved topics. Deliberately minimal — no folders, tags, search, or export
 * (the V1 scope guardrail). Each row is a card: category eyebrow, title, an
 * "Open deck" jump, and a trash button to remove it. The header keeps the
 * honest device-only disclosure visible at all times.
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

      {/* Panel: bottom sheet on mobile, right slide-over on desktop */}
      <div className="absolute bottom-0 inset-x-0 md:inset-x-auto md:right-0 md:top-0 h-[72dvh] md:h-full md:w-[420px] bg-[#F7F5EE] border-t md:border-t-0 md:border-l border-[#10231A]/10 rounded-t-[28px] md:rounded-none shadow-[0_-16px_60px_rgba(16,35,26,0.25)] flex flex-col riffle-drawer-enter riffle-motion">
        {/* Header */}
        <div className="shrink-0 px-6 pt-5 pb-5 border-b border-[#10231A]/10">
          {/* Eyebrow + close */}
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 min-w-0">
              <Bookmark className="w-4 h-4 fill-current text-[#1F7A4D] shrink-0" />
              <span className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-[#1F7A4D]">
                Bookmarks
              </span>
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="h-11 w-11 rounded-full border border-[#10231A]/15 flex items-center justify-center text-[#10231A] hover:bg-[#10231A]/[0.05] transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          {/* Title + disclosure */}
          <h2 className="mt-3 font-display font-semibold text-[28px] tracking-[-0.01em] leading-tight text-[#10231A]">
            Saved on this device
          </h2>
          <p className="mt-1 text-[14px] leading-snug text-[#5B6B61]">
            Saved on this device only — no account required.
          </p>
        </div>

        {/* List */}
        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 py-4 flex flex-col gap-4">
          {/* e12s05: gated "Your topics" section — the discoverable entry to the
              topic editor (top-chrome icon → drawer → Edit topics). Data-driven
              from the live filter; hidden entirely when the flag is off. */}
          {showTopicSection && (
            <section
              className="rounded-2xl border border-[#10231A]/10 bg-white p-4"
              aria-label="Your topics"
            >
              <span className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-[#1F7A4D]">
                Your topics
              </span>
              <div className="mt-2.5">
                {topicGroups.length > 0 ? (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {topicGroups.map((group) => (
                        <span
                          key={group}
                          className="rounded-full bg-[#CFE8D5] px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.1em] text-[#10231A]"
                        >
                          {TOPIC_PICKER_SHORT_LABELS[group]}
                        </span>
                      ))}
                    </div>
                    <p className="mt-2.5 text-[12.5px] leading-snug text-[#5B6B61]">
                      Your feed only shows these topics.
                    </p>
                  </>
                ) : (
                  <p className="text-[13px] leading-snug text-[#5B6B61]">
                    All {NARRATIVE_GROUPS.length} topics — your feed shows everything.
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={onEditTopics}
                className="mt-3.5 w-full h-11 min-h-[44px] cursor-pointer rounded-xl border border-[#10231A]/15 font-mono text-[12px] font-medium uppercase tracking-[0.12em] text-[#10231A] hover:bg-[#10231A]/[0.05] transition-colors focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2"
              >
                Edit topics
              </button>
            </section>
          )}
          {entries.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 px-8 text-center">
              <div className="w-12 h-12 rounded-full bg-[#CFE8D5]/60 flex items-center justify-center">
                <Bookmark className="w-5 h-5 text-[#1F7A4D]" />
              </div>
              <p className="font-display text-[18px] font-medium text-[#10231A] leading-snug">
                Nothing saved yet
              </p>
              <p className="text-[13px] leading-relaxed text-[#5B6B61] max-w-[260px]">
                Tap the <span className="text-[#10231A] font-medium">Save</span> bookmark on any story
                you want to revisit — it stays right here on this device.
              </p>
            </div>
          ) : (
            <ul className="flex flex-col gap-3">
              {entries.map((entry) => (
                <li
                  key={entry.topicId}
                  className="rounded-2xl border border-[#10231A]/10 bg-white p-4 flex items-center gap-3"
                >
                  <button
                    type="button"
                    onClick={() => onJump(entry.topicId, entry.title)}
                    className="flex-1 min-w-0 h-full text-left cursor-pointer rounded-xl focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-1"
                    aria-label={`Open saved topic: ${entry.title}`}
                  >
                    <div className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-[#5B6B61] truncate">
                      {entry.category || 'Saved'}
                    </div>
                    <div className="mt-1 font-display text-[22px] font-semibold leading-tight text-[#10231A] truncate">
                      {entry.title}
                    </div>
                    <div className="mt-1.5 inline-flex items-center gap-1 font-mono text-[13px] text-[#1F7A4D]">
                      Open deck
                      <ArrowRight className="w-3.5 h-3.5" />
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemove(entry.topicId)}
                    aria-label={`Remove ${entry.title} from saved topics`}
                    title="Remove from saved"
                    className="h-11 w-11 rounded-full border border-[#10231A]/12 flex items-center justify-center shrink-0 text-[#5B6B61] hover:text-[#10231A] hover:border-[#10231A]/25 hover:bg-[#10231A]/[0.03] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-1"
                  >
                    <Trash2 className="w-[18px] h-[18px]" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};
