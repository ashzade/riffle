import React, { useState, useEffect, useRef } from 'react';
import { MoreHorizontal, Share2, ThumbsDown, Loader2 } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../types';
import { shareStoryCard } from '../utils/share';
import { buildShareUrl } from '../utils/shareUrl';
import { telemetryQueue } from '../services/telemetryService';
import { useCardVote, CardVoteFeatures } from './FeedbackButtons';

interface CardMoreMenuProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  /** Canonical feed card id (the deck's hook card) — the key the ranking engine scores. */
  cardId: string;
  /** Index of this card within the topic deck — deep-links the shared URL to it. */
  cardIndex?: number;
  feedPool?: string;
  isResurfaced?: boolean;
  features?: CardVoteFeatures;
  /** Match the neighbouring SaveButton size. */
  size?: 'compact' | 'wide';
  className?: string;
}

/**
 * Per-card "…" overflow menu (replaces the always-visible thumbs-up/down pair
 * and the standalone Share pill). Collapsed by default; expands to:
 *   • Share — bakes the 9:16 story card and shares it (docs/riffle-v2.md §2.2).
 *   • Show less like this — the former thumbs-down vote (recorded to the
 *     telemetry queue; casting it again clears the vote).
 */
export const CardMoreMenu: React.FC<CardMoreMenuProps> = ({
  card,
  topic,
  cardId,
  cardIndex,
  feedPool,
  isResurfaced,
  features,
  size = 'compact',
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // e07s02: activating a menu item closes the menu; focus returns to the
  // trigger instead of falling to <body> when the item unmounts.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeMenu = (): void => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const { vote, castVote } = useCardVote(cardId, {
    topicId: topic.id,
    feedPool,
    isResurfaced,
    features,
  });

  // Close on outside tap or Escape.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleShare = async () => {
    closeMenu();
    if (busy) return;
    setBusy(true);
    try {
      await shareStoryCard(card, topic, { url: buildShareUrl(topic, cardIndex) });
      telemetryQueue.recordShare(cardId, topic.id, 'image');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('riffle:topic-shared', {
            detail: { topicId: topic.id, cardId },
          })
        );
      }
    } catch (err) {
      console.warn('[Share] Story card share failed:', err);
    } finally {
      setBusy(false);
    }
  };

  const isWide = size === 'wide';
  const downActive = vote === 'down';

  return (
    <div ref={rootRef} className={`relative inline-flex shrink-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More options"
        title="More options"
        // V1 audit (UX §4): transparent 44×44 hit target on mobile (the
        // `after:` pseudo-element expands the tappable box 8px on every side
        // without inflating the visible 28px circle).
        className={`${isWide ? 'w-11 h-11' : 'w-7 h-7'} relative riffle-hit-44 rounded-full border flex items-center justify-center transition-colors active:scale-90 cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2 ${
          open
            ? 'border-[#1F7A4D] bg-[#CFE8D5]/70 text-[#1F7A4D]'
            : 'border-[#10231A]/15 bg-[#F7F5EE] text-[#5B6B61] hover:text-[#10231A] hover:border-[#1F7A4D]'
        }`}
      >
        <MoreHorizontal className={isWide ? 'w-4 h-4' : 'w-3.5 h-3.5'} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Card options"
          className="absolute right-0 top-full z-50 mt-2 w-[208px] rounded-2xl bg-white border border-[#10231A]/10 shadow-[0_12px_32px_rgba(16,35,26,0.18)] p-1.5"
        >
          <button
            type="button"
            role="menuitem"
            onClick={handleShare}
            disabled={busy}
            className="w-full flex items-center gap-2.5 px-3 py-2 min-h-11 rounded-xl text-left text-[13px] font-sans font-medium text-[#10231A] hover:bg-[#F5F4EF] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait focus-visible:outline-2 focus-visible:outline-[#1F7A4D]"
          >
            {busy ? (
              <Loader2 className="w-4 h-4 text-[#5B6B61] animate-spin riffle-motion shrink-0" />
            ) : (
              <Share2 className="w-4 h-4 text-[#5B6B61] shrink-0" />
            )}
            <span>{busy ? 'Preparing…' : 'Share'}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            aria-pressed={downActive}
            onClick={() => {
              castVote('down');
              closeMenu();
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2 min-h-11 rounded-xl text-left text-[13px] font-sans font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#1F7A4D] ${
              downActive ? 'text-rose-700 bg-rose-50' : 'text-[#10231A] hover:bg-[#F5F4EF]'
            }`}
          >
            <ThumbsDown className={`w-4 h-4 shrink-0 ${downActive ? 'text-rose-700' : 'text-[#5B6B61]'}`} />
            <span>Show less like this</span>
          </button>
        </div>
      )}
    </div>
  );
};
