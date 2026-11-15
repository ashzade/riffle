import React, { useEffect, useRef } from 'react';
import { X, ChevronLeft, ChevronRight, MousePointer2, ThumbsUp, ThumbsDown, Bookmark } from 'lucide-react';

interface HelpOverlayProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Help overlay (docs/feed-improvements.md §3, W1.5).
 *
 * Slides in from the left over the feed. Opening it never moves the user —
 * closing returns to the exact topic and slide they were on (the overlay is
 * pure presentation; feed state is untouched).
 *
 * Open: swipe right on a topic's first card · drag right on a first card
 * (pointer) · `?` or `H` key · the visually-hidden "How Riffle works" button.
 * Close: Back to topic · `Escape` · swipe/drag left.
 */
export const HelpOverlay: React.FC<HelpOverlayProps> = ({ open, onClose }) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  // Escape closes; focus the panel while open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    panelRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Swipe / drag left closes.
  useEffect(() => {
    if (!open) return;
    const el = panelRef.current;
    if (!el) return;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (t) touchStartRef.current = { x: t.clientX, y: t.clientY };
    };
    const onEnd = (e: TouchEvent) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      const t = e.changedTouches[0];
      if (!start || !t) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4 && dx < 0) onClose();
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchend', onEnd);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="How Riffle works">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-[#10231A]/50" onClick={onClose} />

      {/* Panel — slides in from the left */}
      <div
        ref={panelRef}
        tabIndex={-1}
        className="absolute inset-y-0 left-0 w-full max-w-md bg-[#F7F5EE] shadow-2xl flex flex-col animate-[help-slide-in_220ms_ease-out] outline-none"
      >
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-[#10231A]/10 shrink-0">
          <h2 className="font-display font-semibold text-[#10231A] text-lg tracking-tight">How Riffle works</h2>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full border border-[#10231A]/15 flex items-center justify-center text-[#5B6B61] hover:text-[#10231A] hover:border-[#1F7A4D] transition-colors cursor-pointer"
            aria-label="Close help"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-5 sm:px-6 py-5">
          <ul className="space-y-4">
            <li className="flex items-start gap-3">
              <ChevronRight className="w-5 h-5 text-[#1F7A4D] shrink-0 mt-0.5 rotate-90" />
              <p className="text-[14px] font-sans text-[#10231A] leading-snug">
                <span className="font-semibold">Swipe up</span> to jump to a new topic.
              </p>
            </li>
            <li className="flex items-start gap-3">
              <ChevronRight className="w-5 h-5 text-[#1F7A4D] shrink-0 mt-0.5" />
              <p className="text-[14px] font-sans text-[#10231A] leading-snug">
                <span className="font-semibold">Swipe left</span> to go deeper into the topic you’re on.
              </p>
            </li>
            <li className="flex items-start gap-3">
              <MousePointer2 className="w-5 h-5 text-[#F2B138] shrink-0 mt-0.5" />
              <p className="text-[14px] font-sans text-[#10231A] leading-snug">
                <span className="font-semibold">Swipe right on a topic’s first card</span> to open this help — you’ll
                come right back where you were.
              </p>
            </li>
            <li className="flex items-start gap-3">
              <span className="inline-flex items-center gap-1 shrink-0 mt-0.5">
                <ThumbsUp className="w-5 h-5 text-[#1F7A4D]" />
                <ThumbsDown className="w-5 h-5 text-rose-600" />
              </span>
              <p className="text-[14px] font-sans text-[#10231A] leading-snug">
                <span className="font-semibold">More like this / Less like this</span> tunes what Riffle shows you.
              </p>
            </li>
            <li className="flex items-start gap-3">
              <Bookmark className="w-5 h-5 text-[#F2B138] shrink-0 mt-0.5" />
              <p className="text-[14px] font-sans text-[#10231A] leading-snug">
                <span className="font-semibold">Bookmark</span> to save a topic for later.
              </p>
            </li>
          </ul>
        </div>

        <div className="px-5 sm:px-6 py-4 border-t border-[#10231A]/10 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="w-full h-11 rounded-full bg-[#1F7A4D] text-[#F7F5EE] font-sans font-semibold text-[15px] hover:bg-[#18623D] transition-colors cursor-pointer flex items-center justify-center gap-2"
          >
            <ChevronLeft className="w-4 h-4" />
            Back to topic
          </button>
        </div>
      </div>
    </div>
  );
};
