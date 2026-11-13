import React, { useState } from 'react';
import { Share2, Check, Loader2 } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../types';
import { shareStoryCard } from '../utils/share';
import { buildShareUrl } from '../utils/shareUrl';
import { telemetryQueue } from '../services/telemetryService';

interface ShareButtonProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  /** Index of this card within the topic deck — deep-links the shared URL to it. */
  cardIndex?: number;
  className?: string;
}

/**
 * Share action for the shareable story card engine (docs/smartscroll-v2.md §2.2).
 *
 * Bakes a 9:16 portrait PNG of the card and shares it via the Web Share API
 * (or downloads as a fallback). The share carries the image, a short text
 * blurb, and a link back to the app at this topic/card
 * (docs/smartscroll-improvements.md §4).
 */
export const ShareButton: React.FC<ShareButtonProps> = ({ card, topic, cardIndex, className = '' }) => {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const canonicalCardId = topic.cardId || card.id;

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      await shareStoryCard(card, topic, { url: buildShareUrl(topic, cardIndex) });
      telemetryQueue.recordShare(canonicalCardId, topic.id, 'image');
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
