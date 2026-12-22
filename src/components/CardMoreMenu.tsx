import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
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
  /** Optional reader-facing explanation shown at the top of the menu ("Why am I seeing this?"). */
  feedReasonLabel?: string;
  /** Optional callback fired when the menu opens while a feed reason is shown. */
  onReasonViewed?: () => void;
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
  feedReasonLabel,
  onReasonViewed,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // e07s02: activating a menu item closes the menu; focus returns to the
  // trigger instead of falling to <body> when the item unmounts.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuPos, setMenuPos] = useState<{
    top?: number;
    bottom?: number;
    right: number;
  } | null>(null);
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

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const rect = trigger.getBoundingClientRect();
    const right = Math.max(8, window.innerWidth - rect.right);
    const estimatedHeight = feedReasonLabel ? 210 : 120;
    // Leave clearance for the bottom footer bar (~84px) so the menu never hides behind it.
    const bottomReserve = 84;
    const spaceBelow = window.innerHeight - rect.bottom - bottomReserve;
    const spaceAbove = rect.top - 12;
    if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
      setMenuPos({
        bottom: Math.max(8, window.innerHeight - rect.top + 8),
        right,
      });
    } else {
      setMenuPos({
        top: Math.max(8, rect.bottom + 8),
        right,
      });
    }
  }, [feedReasonLabel]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    updateMenuPosition();
  }, [open, updateMenuPosition]);

  // Close on outside tap, Escape, resize, or scroll (so a portaled menu never drifts).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    const onDismiss = () => setOpen(false);
    const onResize = () => updateMenuPosition();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onDismiss, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onDismiss, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, updateMenuPosition]);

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
        onClick={() => {
          setOpen((o) => {
            const next = !o;
            if (next && feedReasonLabel) {
              onReasonViewed?.();
            }
            return next;
          });
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More options"
        title="More options"
        // V1 audit (UX §4): transparent 44×44 hit target on mobile (the
        // `after:` pseudo-element expands the tappable box 8px on every side
        // without inflating the visible 28px circle).
        className={`${isWide ? 'w-11 h-11' : 'w-7 h-7'} relative riffle-hit-44 rounded-full flex items-center justify-center transition-colors active:scale-90 cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2 ${
          open
            ? 'bg-[#CFE8D5]/70 text-[#1F7A4D]'
            : 'bg-transparent text-[#5B6B61] hover:text-[#10231A] hover:bg-[#10231A]/5'
        }`}
      >
        <MoreHorizontal className={isWide ? 'w-5 h-5' : 'w-[18px] h-[18px]'} strokeWidth={1.75} />
      </button>

      {open &&
        menuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Card options"
            style={{
              right: `${menuPos.right}px`,
              ...(menuPos.bottom !== undefined
                ? { bottom: `${menuPos.bottom}px` }
                : { top: `${menuPos.top ?? 0}px` }),
            }}
            className="fixed z-[75] w-[232px] max-w-[calc(100vw-2rem)] rounded-2xl bg-white border border-[#10231A]/10 shadow-[0_12px_32px_rgba(16,35,26,0.18)] p-1.5"
          >
            {feedReasonLabel && (
              <div className="px-3 pt-2.5 pb-2.5 mb-1 border-b border-[#10231A]/10 select-text">
                <p className="text-[13px] font-sans font-semibold text-[#10231A] leading-snug">
                  Why am I seeing this?
                </p>
                <p className="mt-0.5 text-[12px] font-sans font-normal text-[#5B6B61] leading-snug break-words">
                  {feedReasonLabel}
                </p>
              </div>
            )}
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
          </div>,
          document.body
        )}
    </div>
  );
};
