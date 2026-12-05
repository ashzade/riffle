import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Check, Loader2, MoreHorizontal } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../types';
import { shareStoryCard } from '../utils/share';
import { buildShareUrl } from '../utils/shareUrl';
import { telemetryQueue } from '../services/telemetryService';
import {
  FEEDBACK_SYNC_EVENT,
  FeedbackVote,
  loadFeedbackVotes,
  persistFeedbackVote,
} from './FeedbackButtons';

interface CardOverflowMenuProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  cardIndex?: number;
  canonicalCardId?: string;
  isActive?: boolean;
  size?: 'compact' | 'wide';
  features?: {
    score?: number;
    focusTag?: string;
    labelSource?: string;
    sourceLabel?: string;
    qualityVersion?: number;
    cardType?: string;
  };
  className?: string;
}

interface MenuPosition {
  top?: number;
  bottom?: number;
  right: number;
}

/**
 * Overflow `...` menu for secondary card actions (`Share` and `Show less like this`).
 * Collapsed by default; renders its popover via a portal so it is never clipped
 * by card overflow containers on mobile or wide layouts.
 */
export const CardOverflowMenu: React.FC<CardOverflowMenuProps> = ({
  card,
  topic,
  cardIndex,
  canonicalCardId,
  isActive = true,
  size = 'compact',
  features,
  className = '',
}) => {
  const effectiveCardId = canonicalCardId ?? topic.cardId ?? card.id;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareDone, setShareDone] = useState(false);
  const [vote, setVote] = useState<FeedbackVote>(() =>
    effectiveCardId ? loadFeedbackVotes()[effectiveCardId] ?? null : null
  );

  useEffect(() => {
    setVote(effectiveCardId ? loadFeedbackVotes()[effectiveCardId] ?? null : null);
    if (!effectiveCardId || typeof window === 'undefined') return;
    const onSync = (e: Event) => {
      const detail = (e as CustomEvent<{ cardId: string; vote: FeedbackVote }>).detail;
      if (detail?.cardId === effectiveCardId) {
        setVote(detail.vote);
      }
    };
    window.addEventListener(FEEDBACK_SYNC_EVENT, onSync);
    return () => window.removeEventListener(FEEDBACK_SYNC_EVENT, onSync);
  }, [effectiveCardId]);

  useEffect(() => {
    if (!isActive) {
      setOpen(false);
    }
  }, [isActive]);

  useEffect(() => {
    setOpen(false);
  }, [card.id]);

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn || typeof window === 'undefined') return;
    const rect = btn.getBoundingClientRect();
    const right = Math.max(12, window.innerWidth - rect.right);
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow >= 132 || rect.top < 140) {
      setPosition({ top: rect.bottom + 8, right });
    } else {
      setPosition({ bottom: window.innerHeight - rect.top + 8, right });
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        (triggerRef.current && triggerRef.current.contains(target)) ||
        (menuRef.current && menuRef.current.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      setOpen(false);
    };

    const handleResize = () => updatePosition();

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [open, updatePosition]);

  const handleToggleOpen = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!open) {
      updatePosition();
      setOpen(true);
    } else {
      setOpen(false);
    }
  };

  const handleShare = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (shareBusy) return;
    setShareBusy(true);
    try {
      await shareStoryCard(card, topic, { url: buildShareUrl(topic, cardIndex) });
      telemetryQueue.recordShare(effectiveCardId, topic.id, 'image');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('riffle:topic-shared', {
            detail: { topicId: topic.id, cardId: effectiveCardId },
          })
        );
      }
      setShareDone(true);
      setTimeout(() => setShareDone(false), 2000);
      // e07s02: activating an item returns focus to the trigger (the menu
      // unmounts its portal; focus would otherwise fall to <body>). Escape
      // already did this; item activation was the missing path.
      setOpen(false);
      triggerRef.current?.focus();
    } catch (err) {
      console.warn('[Share] Story card share failed:', err);
    } finally {
      setShareBusy(false);
    }
  };

  const handleShowLess = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next: FeedbackVote = vote === 'down' ? null : 'down';
    setVote(next);
    if (effectiveCardId) {
      const extraObj = {
        ...(topic.feedPool ? { pool: topic.feedPool } : {}),
        ...(topic.isResurfaced !== undefined ? { isResurfaced: topic.isResurfaced } : {}),
        ...(features || {}),
      };
      const extra = Object.keys(extraObj).length > 0 ? extraObj : undefined;
      if (next === 'down') {
        telemetryQueue.recordFeedback(effectiveCardId, topic.id, false, extra);
      } else {
        telemetryQueue.clearFeedback(effectiveCardId, topic.id);
      }
      persistFeedbackVote(effectiveCardId, next);
    }
    setOpen(false);
    triggerRef.current?.focus();
  };

  const isWide = size === 'wide';
  const isDownvoted = vote === 'down';

  const triggerBase =
    'w-11 h-11 rounded-full border flex items-center justify-center transition-colors active:scale-95 cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[#1F7A4D] focus-visible:outline-offset-2';

  const triggerColors = open
    ? 'border-[#1F7A4D] bg-[#CFE8D5]/55 text-[#10231A]'
    : isDownvoted
      ? 'border-rose-600/40 bg-rose-50 text-rose-700'
      : isWide
        ? 'border-[#C9CFC8] bg-transparent hover:border-[#1F7A4D] text-[#10231A] hover:text-[#1F7A4D]'
        : 'border-[#10231A]/15 bg-[#F7F5EE] hover:border-[#1F7A4D] text-[#10231A] hover:text-[#1F7A4D]';

  const menuContent =
    open && position && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Topic actions"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: position.top !== undefined ? `${position.top}px` : undefined,
              bottom: position.bottom !== undefined ? `${position.bottom}px` : undefined,
              right: `${position.right}px`,
            }}
            className="z-50 min-w-[208px] rounded-2xl bg-[#FDFCF9] border border-[#10231A]/12 shadow-[0_10px_28px_rgba(16,35,26,0.14)] py-1.5 select-none"
          >
            <button
              type="button"
              role="menuitem"
              onClick={handleShare}
              disabled={shareBusy}
              className="w-full min-h-[44px] px-4 py-2.5 flex items-center justify-between gap-3 text-left text-[15px] font-sans font-medium text-[#10231A] hover:bg-[#CFE8D5]/45 transition-colors cursor-pointer disabled:opacity-60"
            >
              <span>{shareBusy ? 'Preparing…' : shareDone ? 'Shared' : 'Share'}</span>
              {shareBusy ? (
                <Loader2 className="w-4 h-4 animate-spin riffle-motion text-[#5B6B61] shrink-0" />
              ) : shareDone ? (
                <Check className="w-4 h-4 text-[#1F7A4D] shrink-0" />
              ) : null}
            </button>

            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={isDownvoted}
              onClick={handleShowLess}
              className={`w-full min-h-[44px] px-4 py-2.5 flex items-center justify-between gap-3 text-left text-[15px] font-sans font-medium transition-colors cursor-pointer ${
                isDownvoted
                  ? 'text-rose-700 bg-rose-50/80 hover:bg-rose-50'
                  : 'text-[#10231A] hover:bg-[#CFE8D5]/45'
              }`}
            >
              <span>Show less like this</span>
              {isDownvoted && <Check className="w-4 h-4 text-rose-700 shrink-0" />}
            </button>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggleOpen}
        className={`${triggerBase} ${triggerColors} ${className}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More options"
        title="More options"
      >
        <MoreHorizontal className="w-4 h-4 shrink-0" />
      </button>
      {menuContent}
    </>
  );
};
