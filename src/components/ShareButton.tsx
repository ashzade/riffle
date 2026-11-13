import React, { useState } from 'react';
import { Share2, Check, Loader2, Image as ImageIcon } from 'lucide-react';
import { FeedCard, TopicDirectoryItem } from '../types';
import { shareStoryCard } from '../utils/share';
import { buildShareUrl } from '../utils/shareUrl';
import { telemetryQueue } from '../services/telemetryService';

interface ShareButtonProps {
  card: FeedCard;
  topic: TopicDirectoryItem;
  /** Index of this card within the topic deck — deep-links the share URL to it. */
  cardIndex?: number;
  className?: string;
}

/**
 * Share controls (docs/smartscroll-improvements.md §4).
 *
 * Primary: share a clean, tracking-free URL that deep-links into the topic at
 * this card (Web Share API when available, copy-to-clipboard fallback).
 * Secondary: bake the story card into a 9:16 PNG (docs/smartscroll-v2.md §2.2).
 */
export const ShareButton: React.FC<ShareButtonProps> = ({ card, topic, cardIndex, className = '' }) => {
  const [urlBusy, setUrlBusy] = useState(false);
  const [urlDone, setUrlDone] = useState(false);
  const [imgBusy, setImgBusy] = useState(false);

  const shareUrl = buildShareUrl(topic, cardIndex);
  const shareText =
    topic.takeaways?.[0] || topic.featuredQuote || `Check out ${topic.displayName} on SmartScroll`;
  const canonicalCardId = topic.cardId || card.id;

  const handleShareUrl = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!shareUrl || urlBusy) return;
    setUrlBusy(true);
    try {
      // Prefer the native share sheet (carries the URL + preview).
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: topic.displayName, text: shareText, url: shareUrl });
          telemetryQueue.recordShare(canonicalCardId, topic.id, 'url');
          setUrlDone(true);
          setTimeout(() => setUrlDone(false), 2000);
          return;
        } catch {
          // User cancelled the share sheet — fall through to copy.
        }
      }
      // Fallback: copy the link to the clipboard.
      try {
        await navigator.clipboard.writeText(shareUrl);
      } catch {
        // Clipboard blocked (e.g. non-secure context) — open the link instead.
        window.open(shareUrl, '_blank', 'noopener');
      }
      telemetryQueue.recordShare(canonicalCardId, topic.id, 'url');
      setUrlDone(true);
      setTimeout(() => setUrlDone(false), 2000);
    } finally {
      setUrlBusy(false);
    }
  };

  const handleShareImage = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (imgBusy) return;
    setImgBusy(true);
    try {
      await shareStoryCard(card, topic);
      telemetryQueue.recordShare(canonicalCardId, topic.id, 'image');
    } catch (err) {
      console.warn('[Share] Story card image failed:', err);
    } finally {
      setImgBusy(false);
    }
  };

  const base =
    'inline-flex items-center justify-center gap-1 h-7 rounded-full border bg-white text-[10px] font-mono uppercase tracking-wider transition-colors cursor-pointer active:scale-95 shrink-0';

  return (
    <div className={`inline-flex items-center gap-1.5 ${className}`}>
      {/* Primary: share a deep-link URL */}
      <button
        type="button"
        onClick={handleShareUrl}
        disabled={urlBusy || !shareUrl}
        className={`${base} px-2.5 ${shareUrl ? 'border-[#E2E2E2] hover:border-neutral-900 text-neutral-800 hover:text-neutral-950' : 'border-neutral-100 text-neutral-300 cursor-not-allowed'}`}
        title={shareUrl ? 'Share a link to this topic' : 'Sharing unavailable for this topic'}
        aria-label="Share a link to this topic"
      >
        {urlBusy ? (
          <Loader2 className="w-3 h-3 animate-spin" />
        ) : urlDone ? (
          <Check className="w-3 h-3 text-emerald-600" />
        ) : (
          <Share2 className="w-3 h-3" />
        )}
        <span>{urlDone ? 'Copied' : 'Share'}</span>
      </button>

      {/* Secondary: bake + share the story-card image */}
      <button
        type="button"
        onClick={handleShareImage}
        disabled={imgBusy}
        className={`${base} w-7 border-[#E2E2E2] hover:border-neutral-900 text-neutral-500 hover:text-neutral-950`}
        title="Share as an image"
        aria-label="Share as an image"
      >
        {imgBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <ImageIcon className="w-3 h-3" />}
      </button>
    </div>
  );
};
