import React, { useState } from 'react';
import { Share2, Check, Loader2 } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../types';
import { shareStoryCard } from '../utils/share';

interface ShareButtonProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  className?: string;
}

/**
 * Share action for the shareable story card engine (docs/smartscroll-v2.md §2.2).
 * Bakes a 9:16 portrait PNG of the card, then shares via the Web Share API
 * (or downloads as a fallback).
 */
export const ShareButton: React.FC<ShareButtonProps> = ({ card, topic, className = '' }) => {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      await shareStoryCard(card, topic);
      setDone(true);
      setTimeout(() => setDone(false), 2000);
    } catch (err) {
      console.warn('[Share] Story card share failed:', err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      onClick={handleClick}
      disabled={busy}
      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-neutral-200 hover:border-neutral-900 bg-white/90 text-[10px] font-mono uppercase tracking-wider text-neutral-700 hover:text-neutral-950 transition-colors cursor-pointer active:scale-95 shadow-xs shrink-0 ${className}`}
      title="Share this story card"
      aria-label="Share this story card"
    >
      {busy ? (
        <Loader2 className="w-3 h-3 animate-spin" />
      ) : done ? (
        <Check className="w-3 h-3 text-emerald-600" />
      ) : (
        <Share2 className="w-3 h-3" />
      )}
      <span>{busy ? 'Preparing' : 'Share'}</span>
    </button>
  );
};
