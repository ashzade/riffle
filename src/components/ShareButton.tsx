import React, { useState } from 'react';
import { Share2, Check, Loader2, Image as ImageIcon, Link2 } from 'lucide-react';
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
    'inline-flex items-center gap-1 px-2.5 py-1 rounded-full border bg-white/90 text-[10px] font-mono uppercase tracking-wider transition-colors cursor-pointer active:scale-95 shadow-xs shrink-0';

  return (
    <div className={`inline-flex items-center gap-1.5 ${className}`}>
      {/* Primary: share a deep-link URL */}
      <button
        onClick={handleShareUrl}
        disabled={urlBusy || !shareUrl}
        className={`${base} ${shareUrl ? 'border-neutral-200 hover:border-neutral-900 text-neutral-700 hover:text-neutral-950' : 'border-neutral-100 text-neutral-300 cursor-not-allowed'}`}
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
        onClick={handleShareImage}
        disabled={imgBusy}
        className={`${base} border-neutral-200 hover:border-neutral-900 text-neutral-500 hover:text-neutral-950 px-2`}
        title="Share as an image"
        aria-label="Share as an image"
      >
        {imgBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <ImageIcon className="w-3 h-3" />}
      </button>

      {/* Link affordance hint (subtle) */}
      {urlDone && shareUrl && (
        <span className="inline-flex items-center gap-1 text-[9px] font-mono text-emerald-600">
          <Link2 className="w-2.5 h-2.5" /> link copied
        </span>
      )}
    </div>
  );
};
