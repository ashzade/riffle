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
 * Share action for the shareable story card engine (docs/riffle-v2.md §2.2).
 *
 * Bakes a 9:16 portrait PNG of the card and shares it via the Web Share API
 * (or downloads as a fallback). The share carries the image, a short text
 * blurb, and a link back to the app at this topic/card
 * (docs/riffle-improvements.md §4).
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
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('riffle:topic-shared', {
            detail: { topicId: topic.id, cardId: canonicalCardId },
          })
        );
      }
      setDone(true);
      setTimeout(() => setDone(false), 2000);
    } catch (err) {
      console.warn('[Share] Story card share failed:', err);
    } finally {
      setBusy(false);
    }
  };

  const base =
    'inline-flex items-center justify-center gap-1 h-7 rounded-full border bg-[#F7F5EE] text-[10px] font-mono font-medium uppercase tracking-[0.14em] transition-colors cursor-pointer active:scale-95 shrink-0';

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={busy}
      className={`${base} px-2.5 border-[#10231A]/15 hover:border-[#1F7A4D] text-[#10231A] hover:text-[#1F7A4D] ${className}`}
      title="Share this story card"
      aria-label="Share this story card"
    >
      {busy ? (
        <Loader2 className="w-3 h-3 animate-spin" />
      ) : done ? (
        <Check className="w-3 h-3 text-[#1F7A4D]" />
      ) : (
        <Share2 className="w-3 h-3" />
      )}
      <span>{busy ? 'Preparing' : 'Share'}</span>
    </button>
  );
};
